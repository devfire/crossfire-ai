import type {
  SttProvider,
  SttStream,
  SttStreamHandlers,
  SttWriteMeta,
} from "./types.js";

/** Rotating debate phrases so local UX shows real transcript.* events without a cloud key. */
const MOCK_LINES = [
  "First off, we still have topicality unresolved on the plan text.",
  "Our solvency evidence shows implementation within one year under the federal standard.",
  "The negative has dropped the economy impact and cannot reclaim it in final focus.",
  "Weigh this as magnitude times probability: climate outweighs politics.",
  "Cross apply the terminal uniqueness from the midterms card.",
  "Their framework excludes actor specificity which we answer with role of the ballot.",
];

/** Silence / near-silence does not invent debate text. */
const ENERGY_FLOOR = 0.015;

/**
 * Mock STT: emits progressive partials only while energy is present,
 * and finals on speech_end / commit. Perfect path for offline + CI.
 */
export class MockSttProvider implements SttProvider {
  readonly id = "mock" as const;

  open(handlers: SttStreamHandlers): SttStream {
    return new MockSttStream(handlers);
  }
}

class MockSttStream implements SttStream {
  readonly provider = "mock" as const;
  private lineIndex = 0;
  private partialChars = 0;
  private utteranceStartMs = Date.now();
  private active = false;
  private closed = false;
  private chunksInUtterance = 0;
  private energeticChunks = 0;
  private lastPartial = "";

  constructor(private readonly handlers: SttStreamHandlers) {
    queueMicrotask(() => this.handlers.onReady?.({ provider: "mock" }));
  }

  write(meta: SttWriteMeta): void {
    if (this.closed) return;
    const rms = meta.rms ?? rmsFromPcm(meta.pcm);
    const energetic = rms >= ENERGY_FLOOR;

    if (!this.active) {
      // Only open an utterance when energy arrives (silence does not invent text).
      if (!energetic) return;
      this.active = true;
      this.utteranceStartMs = Date.now();
      this.partialChars = 0;
      this.chunksInUtterance = 0;
      this.energeticChunks = 0;
      this.lastPartial = "";
    }

    this.chunksInUtterance += 1;
    if (!energetic) return;
    this.energeticChunks += 1;

    // ~ every other energetic chunk grow the partial by a few words.
    if (this.energeticChunks % 2 === 0) {
      const line = MOCK_LINES[this.lineIndex % MOCK_LINES.length] ?? "";
      this.partialChars = Math.min(
        line.length,
        this.partialChars + 6 + (this.energeticChunks % 5),
      );
      const text = line.slice(0, this.partialChars).trim();
      if (text && text !== this.lastPartial) {
        this.lastPartial = text;
        this.handlers.onPartial({ text, tMs: Date.now() });
      }
    }
  }

  mark(event: "speech_start" | "speech_end" | "ptt_down" | "ptt_up"): void {
    if (this.closed) return;
    if (event === "speech_start" || event === "ptt_down") {
      // Wait for energy-bearing write before inventing text.
      this.active = false;
      this.utteranceStartMs = Date.now();
      this.partialChars = 0;
      this.chunksInUtterance = 0;
      this.energeticChunks = 0;
      this.lastPartial = "";
      return;
    }
    if (event === "speech_end" || event === "ptt_up") {
      this.finalize();
    }
  }

  commit(): void {
    this.finalize();
  }

  close(): void {
    if (this.closed) return;
    this.finalize();
    this.closed = true;
  }

  private finalize(): void {
    if (this.closed || !this.active) return;
    // No energy-bearing audio → no fake final.
    if (this.energeticChunks === 0 && !this.lastPartial) {
      this.active = false;
      return;
    }
    const line = MOCK_LINES[this.lineIndex % MOCK_LINES.length] ?? "";
    this.lineIndex += 1;
    const text = (this.lastPartial || line).trim();
    this.active = false;
    this.lastPartial = "";
    this.energeticChunks = 0;
    if (!text) return;
    const t1 = Date.now();
    this.handlers.onFinal({
      text,
      t0Ms: this.utteranceStartMs,
      t1Ms: t1,
    });
  }
}

function rmsFromPcm(pcm: Buffer): number {
  const samples = pcm.byteLength / 2;
  if (samples === 0) return 0;
  let sumSq = 0;
  for (let i = 0; i < samples; i++) {
    const s = pcm.readInt16LE(i * 2) / 32768;
    sumSq += s * s;
  }
  return Math.min(1, Math.sqrt(sumSq / samples));
}
