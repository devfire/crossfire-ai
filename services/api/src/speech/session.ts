import {
  TARGET_PCM_SAMPLE_RATE,
  type ClientMessage,
} from "@crossfire/contracts";

export interface AudioIngestResult {
  lastSeq: number;
  chunks: number;
  bytes: number;
  rms: number;
  speaking: boolean;
  /** True when caller should emit audio.ack on the wire. */
  shouldAck: boolean;
}

/**
 * Per-WS-connection speech ingest path.
 * STT vendor integrates here later; today we validate PCM and surface metrics.
 */
export class SpeechSession {
  private chunks = 0;
  private bytes = 0;
  private lastSeq = 0;
  private speaking = false;
  private chunksSinceAck = 0;
  private lastRms = 0;

  /** Decode / validate one client audio message. */
  handle(msg: Extract<ClientMessage, { type: "audio.chunk" | "audio.mark" }>): AudioIngestResult {
    if (msg.type === "audio.mark") {
      if (msg.event === "speech_start" || msg.event === "ptt_down") {
        this.speaking = true;
      } else if (msg.event === "speech_end" || msg.event === "ptt_up") {
        this.speaking = false;
      }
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
    if (!Number.isFinite(msg.sampleRate) || msg.sampleRate < 8_000 || msg.sampleRate > 48_000) {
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

    // Soft preference for 16k; still accept native rates for later resample on STT edge.
    void TARGET_PCM_SAMPLE_RATE;

    const rms = computePcmS16leRms(pcm);
    this.chunks += 1;
    this.bytes += pcm.byteLength;
    this.lastSeq = msg.seq;
    this.lastRms = rms;
    this.chunksSinceAck += 1;

    // Auto-mark speaking on energy if client didn't send marks.
    if (rms > 0.02) {
      this.speaking = true;
    }

    // Ack every chunk for responsive meters (small JSON).
    const shouldAck = true;
    this.chunksSinceAck = 0;

    return {
      lastSeq: this.lastSeq,
      chunks: this.chunks,
      bytes: this.bytes,
      rms: this.lastRms,
      speaking: this.speaking,
      shouldAck,
    };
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

/** RMS normalized roughly to 0..1 for int16 PCM mono. */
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
