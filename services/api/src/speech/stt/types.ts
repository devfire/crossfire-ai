/**
 * Vendor-agnostic streaming STT surface.
 * FE never sees this — only transcript.* WS events.
 */

export type SttProviderId = "mock" | "elevenlabs" | "nova-sonic";

export interface SttWriteMeta {
  seq: number;
  sampleRate: number;
  /** Base64 PCM s16le (already validated by SpeechSession). */
  dataBase64: string;
  pcm: Buffer;
  /** 0..1 RMS for energy-aware mocks / VAD-light vendors. */
  rms?: number;
}

export interface SttPartial {
  text: string;
  tMs: number;
}

export interface SttFinal {
  text: string;
  t0Ms: number;
  t1Ms: number;
}

export interface SttStreamHandlers {
  onPartial: (p: SttPartial) => void;
  onFinal: (f: SttFinal) => void;
  onError: (code: string, message: string) => void;
  onReady?: (info: { provider: SttProviderId }) => void;
}

export interface SttStream {
  readonly provider: SttProviderId;
  /** Push validated PCM. */
  write(meta: SttWriteMeta): void;
  /** Utterance / mark boundaries from client VAD / PTT. */
  mark(event: "speech_start" | "speech_end" | "ptt_down" | "ptt_up"): void;
  /** Force commit final segment (e.g. end of speech phase). */
  commit(): void;
  close(): void;
}

export interface SttProvider {
  readonly id: SttProviderId;
  open(handlers: SttStreamHandlers): SttStream;
}
