import WebSocket from "ws";
import type {
  SttProvider,
  SttStream,
  SttStreamHandlers,
  SttWriteMeta,
} from "./types.js";

const DEBATE_KEYTERMS = [
  "topicality",
  "solvency",
  "disadvantage",
  "counterplan",
  "framework",
  "contention",
  "impact calculus",
  "uniqueness",
  "link",
  "internal link",
  "terminal impact",
  "permutation",
  "fiat",
  "status quo",
  "affirmative",
  "negative",
  "cross examination",
  "crossfire",
  "final focus",
  "weighing",
  "magnitude",
  "probability",
  "timeframe",
];

export interface ElevenLabsSttConfig {
  apiKey: string;
  /** Default: wss://api.elevenlabs.io */
  baseWsUrl?: string;
  modelId?: string;
  languageCode?: string;
  /** manual uses our speech marks; vad lets Scribe cut segments. */
  commitStrategy?: "manual" | "vad";
}

/**
 * ElevenLabs Scribe v2 Realtime via raw WebSocket (server-side API key).
 * Spec: wss://api.elevenlabs.io/v1/speech-to-text/realtime
 *
 * Auth header xi-api-key. Client tokens intentionally unsupported here —
 * secrets stay on the API process only.
 */
export class ElevenLabsSttProvider implements SttProvider {
  readonly id = "elevenlabs" as const;

  constructor(private readonly cfg: ElevenLabsSttConfig) {}

  open(handlers: SttStreamHandlers): SttStream {
    return new ElevenLabsSttStream(this.cfg, handlers);
  }
}

class ElevenLabsSttStream implements SttStream {
  readonly provider = "elevenlabs" as const;
  private ws: WebSocket | null = null;
  private closed = false;
  private ready = false;
  private queue: SttWriteMeta[] = [];
  private utteranceStartMs = Date.now();
  private firstChunkSent = false;
  private pendingCommit = false;
  private sampleRate = 16_000;

  constructor(
    private readonly cfg: ElevenLabsSttConfig,
    private readonly handlers: SttStreamHandlers,
  ) {
    this.connect();
  }

  private connect(): void {
    const base = (this.cfg.baseWsUrl ?? "wss://api.elevenlabs.io").replace(/\/$/, "");
    const modelId = this.cfg.modelId ?? "scribe_v2_realtime";
    const commitStrategy = this.cfg.commitStrategy ?? "manual";
    const languageCode = this.cfg.languageCode ?? "en";

    const params = new URLSearchParams({
      model_id: modelId,
      audio_format: "pcm_16000",
      commit_strategy: commitStrategy,
      language_code: languageCode,
      include_timestamps: "false",
      // Debate vocab boost — API accepts repeated keyterms query params in some SDKs;
      // we also can only rely on document defaults if rejected.
    });
    for (const term of DEBATE_KEYTERMS) {
      params.append("keyterms", term);
    }

    const url = `${base}/v1/speech-to-text/realtime?${params.toString()}`;
    const ws = new WebSocket(url, {
      headers: { "xi-api-key": this.cfg.apiKey },
    });
    this.ws = ws;

    ws.on("open", () => {
      // session_started may arrive as first message; mark ready then too
    });

    ws.on("message", (raw) => {
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(String(raw)) as Record<string, unknown>;
      } catch {
        return;
      }
      this.onMessage(data);
    });

    ws.on("error", (err) => {
      if (!this.closed) {
        this.handlers.onError("ELEVENLABS_WS", err.message);
      }
    });

    ws.on("close", () => {
      this.ready = false;
      this.ws = null;
    });
  }

  private onMessage(data: Record<string, unknown>): void {
    const type = String(data.message_type ?? "");
    switch (type) {
      case "session_started":
        this.ready = true;
        this.handlers.onReady?.({ provider: "elevenlabs" });
        this.flushQueue();
        if (this.pendingCommit) {
          this.pendingCommit = false;
          this.sendCommit();
        }
        break;
      case "partial_transcript": {
        const text = String(data.text ?? "").trim();
        if (text) {
          this.handlers.onPartial({ text, tMs: Date.now() });
        }
        break;
      }
      case "committed_transcript":
      case "committed_transcript_with_timestamps": {
        const text = String(data.text ?? "").trim();
        if (text) {
          const t1 = Date.now();
          this.handlers.onFinal({
            text,
            t0Ms: this.utteranceStartMs,
            t1Ms: t1,
          });
          this.utteranceStartMs = t1;
        }
        break;
      }
      case "error":
      case "auth_error":
      case "quota_exceeded":
      case "rate_limited":
      case "input_error":
      case "transcriber_error":
      case "chunk_size_exceeded":
      case "commit_throttled":
      case "queue_overflow":
      case "resource_exhausted":
      case "session_time_limit_exceeded":
      case "unaccepted_terms":
      case "insufficient_audio_activity":
        this.handlers.onError(
          `ELEVENLABS_${type.toUpperCase()}`,
          String(data.error ?? data.message ?? type),
        );
        break;
      default:
        break;
    }
  }

  write(meta: SttWriteMeta): void {
    if (this.closed) return;
    this.sampleRate = meta.sampleRate;
    if (!this.ready || this.ws?.readyState !== WebSocket.OPEN) {
      // Bound memory: keep ~3s of 16k PCM chunks
      this.queue.push(meta);
      if (this.queue.length > 80) this.queue.shift();
      return;
    }
    this.sendChunk(meta, false);
  }

  mark(event: "speech_start" | "speech_end" | "ptt_down" | "ptt_up"): void {
    if (this.closed) return;
    if (event === "speech_start" || event === "ptt_down") {
      this.utteranceStartMs = Date.now();
      this.firstChunkSent = false;
      return;
    }
    if (event === "speech_end" || event === "ptt_up") {
      this.commit();
    }
  }

  commit(): void {
    if (this.closed) return;
    if (!this.ready || this.ws?.readyState !== WebSocket.OPEN) {
      this.pendingCommit = true;
      return;
    }
    this.sendCommit();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      if (this.ready) this.sendCommit();
    } catch {
      /* ignore */
    }
    this.ws?.close();
    this.ws = null;
    this.queue = [];
  }

  private flushQueue(): void {
    const pending = this.queue;
    this.queue = [];
    for (const meta of pending) {
      this.sendChunk(meta, false);
    }
  }

  private sendChunk(meta: SttWriteMeta, commit: boolean): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const payload: Record<string, unknown> = {
      message_type: "input_audio_chunk",
      audio_base_64: meta.dataBase64,
      commit,
      sample_rate: meta.sampleRate,
    };
    // previous_text only valid on first chunk — seed with resolution domain later via SpeechSession.
    void this.firstChunkSent;
    if (!this.firstChunkSent) {
      this.firstChunkSent = true;
      payload.previous_text = "High school debate round.";
    }
    this.ws.send(JSON.stringify(payload));
  }

  private sendCommit(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    this.ws.send(
      JSON.stringify({
        message_type: "input_audio_chunk",
        audio_base_64: "",
        commit: true,
        sample_rate: this.sampleRate,
      }),
    );
  }
}
