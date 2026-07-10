import { randomUUID } from "node:crypto";
import {
  TARGET_PCM_SAMPLE_RATE,
  type ClientMessage,
  type Utterance,
} from "@crossfire/contracts";
import { getSttProvider, type SttStream } from "./stt/index.js";

export interface AudioIngestResult {
  lastSeq: number;
  chunks: number;
  bytes: number;
  rms: number;
  speaking: boolean;
  shouldAck: boolean;
  /** PCM payload for STT pipeline (set on audio.chunk only). */
  pcm?: Buffer;
  dataBase64?: string;
  sampleRate?: number;
  seq?: number;
}

export interface TranscriptSink {
  onPartial: (text: string, tMs: number) => void;
  onFinal: (utterance: Utterance) => void;
  onError: (code: string, message: string) => void;
}

export interface SpeechSessionOptions {
  /**
   * When false, audio.chunk/mark are rejected until allowAudio() is called.
   * Live rounds call allow once status is live with an active phase.
   */
  allowAudio?: boolean;
  /** RMS threshold treated as “energy present” for speaking sticky bit. */
  energyThreshold?: number;
}

/**
 * Per-WS-connection speech ingest + STT.
 * Validates PCM, meters RMS, and lazily opens the configured SttProvider.
 */
export class SpeechSession {
  private chunks = 0;
  private bytes = 0;
  private lastSeq = 0;
  private speaking = false;
  private lastRms = 0;
  private stt: SttStream | null = null;
  private phaseId: string | null = null;
  private tOffsetMs = Date.now();
  private audioAllowed: boolean;
  private readonly energyThreshold: number;
  /** Silent frames since last energy — clear speaking after enough of them. */
  private silentFrames = 0;
  private readonly silenceFramesToClear = 6;

  constructor(
    private readonly sink: TranscriptSink,
    opts: SpeechSessionOptions = {},
  ) {
    this.audioAllowed = opts.allowAudio ?? true;
    this.energyThreshold = opts.energyThreshold ?? 0.02;
  }

  setPhaseId(phaseId: string | null): void {
    this.phaseId = phaseId;
  }

  /** Permit audio ingest (live round with phase). */
  allowAudio(allowed: boolean): void {
    this.audioAllowed = allowed;
    if (!allowed) {
      this.speaking = false;
      this.silentFrames = 0;
    }
  }

  get isAudioAllowed(): boolean {
    return this.audioAllowed;
  }

  /** Open vendor/mock stream on first real work. */
  private ensureStt(): SttStream {
    if (this.stt) return this.stt;
    const provider = getSttProvider();
    this.stt = provider.open({
      onPartial: (p) => this.sink.onPartial(p.text, p.tMs),
      onFinal: (f) => {
        const utterance: Utterance = {
          id: randomUUID(),
          phaseId: this.phaseId,
          text: f.text,
          t0Ms: f.t0Ms - this.tOffsetMs,
          t1Ms: f.t1Ms - this.tOffsetMs,
          isFinal: true,
        };
        this.sink.onFinal(utterance);
      },
      onError: (code, message) => this.sink.onError(code, message),
    });
    return this.stt;
  }

  /** Decode / validate one client audio message and drive STT. */
  handle(
    msg: Extract<ClientMessage, { type: "audio.chunk" | "audio.mark" }>,
  ): AudioIngestResult {
    if (!this.audioAllowed) {
      throw new SpeechIngestError(
        "AUDIO_NOT_ALLOWED",
        "Audio is only accepted while the round is live with an active phase — start the round first",
      );
    }

    if (msg.type === "audio.mark") {
      if (msg.event === "speech_start" || msg.event === "ptt_down") {
        this.speaking = true;
        this.silentFrames = 0;
      } else if (msg.event === "speech_end" || msg.event === "ptt_up") {
        this.speaking = false;
        this.silentFrames = 0;
      }
      this.ensureStt().mark(msg.event);
      return {
        lastSeq: this.lastSeq,
        chunks: this.chunks,
        bytes: this.bytes,
        rms: this.lastRms,
        speaking: this.speaking,
        shouldAck: true,
      };
    }

    if (msg.codec !== "pcm_s16le") {
      throw new SpeechIngestError(
        "UNSUPPORTED_CODEC",
        `Only pcm_s16le is supported (got ${msg.codec})`,
      );
    }
    if (
      !Number.isFinite(msg.sampleRate) ||
      msg.sampleRate < 8_000 ||
      msg.sampleRate > 48_000
    ) {
      throw new SpeechIngestError(
        "BAD_SAMPLE_RATE",
        `sampleRate out of range: ${msg.sampleRate}`,
      );
    }
    if (!Number.isInteger(msg.seq) || msg.seq < 0) {
      throw new SpeechIngestError("BAD_SEQ", `Invalid seq: ${msg.seq}`);
    }
    if (typeof msg.data !== "string" || msg.data.length === 0) {
      throw new SpeechIngestError("EMPTY_AUDIO", "audio.chunk data is empty");
    }

    const pcm = decodeBase64ToBuffer(msg.data);
    if (pcm.byteLength === 0 || pcm.byteLength % 2 !== 0) {
      throw new SpeechIngestError(
        "BAD_PCM",
        "pcm_s16le payload must be non-empty even byte length",
      );
    }
    if (pcm.byteLength > 64 * 1024) {
      throw new SpeechIngestError("CHUNK_TOO_LARGE", "audio chunk exceeds 64KiB");
    }

    void TARGET_PCM_SAMPLE_RATE;

    const rms = computePcmS16leRms(pcm);
    this.chunks += 1;
    this.bytes += pcm.byteLength;
    this.lastSeq = msg.seq;
    this.lastRms = rms;

    if (rms > this.energyThreshold) {
      this.speaking = true;
      this.silentFrames = 0;
    } else {
      this.silentFrames += 1;
      if (this.silentFrames >= this.silenceFramesToClear) {
        this.speaking = false;
      }
    }

    this.ensureStt().write({
      seq: msg.seq,
      sampleRate: msg.sampleRate,
      dataBase64: msg.data,
      pcm,
      rms,
    });

    return {
      lastSeq: this.lastSeq,
      chunks: this.chunks,
      bytes: this.bytes,
      rms: this.lastRms,
      speaking: this.speaking,
      shouldAck: true,
      pcm,
      dataBase64: msg.data,
      sampleRate: msg.sampleRate,
      seq: msg.seq,
    };
  }

  /** Force STT commit (e.g. end of timed speech). */
  commitTranscript(): void {
    this.stt?.commit();
  }

  close(): void {
    this.stt?.close();
    this.stt = null;
  }

  snapshot(): Omit<AudioIngestResult, "shouldAck"> {
    return {
      lastSeq: this.lastSeq,
      chunks: this.chunks,
      bytes: this.bytes,
      rms: this.lastRms,
      speaking: this.speaking,
    };
  }
}

export class SpeechIngestError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "SpeechIngestError";
  }
}

export function decodeBase64ToBuffer(b64: string): Buffer {
  try {
    return Buffer.from(b64, "base64");
  } catch {
    throw new SpeechIngestError("BAD_BASE64", "Failed to decode base64 audio");
  }
}

export function computePcmS16leRms(pcm: Buffer): number {
  const samples = pcm.byteLength / 2;
  if (samples === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples; i++) {
    const s = pcm.readInt16LE(i * 2) / 32768;
    sumSq += s * s;
  }
  return Math.min(1, Math.sqrt(sumSq / samples));
}
