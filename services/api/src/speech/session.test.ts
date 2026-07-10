import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  SpeechSession,
  SpeechIngestError,
  computePcmS16leRms,
} from "./session.js";

function pcmBase64(samples: number[], amplitude = 16000): string {
  const buf = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i] ?? 0));
    buf.writeInt16LE(Math.round(v * amplitude), i * 2);
  }
  return buf.toString("base64");
}

describe("SpeechSession", () => {
  it("accepts pcm chunk and reports rms/bytes", () => {
    const session = new SpeechSession();
    const data = pcmBase64(Array.from({ length: 320 }, () => 0.5));
    const result = session.handle({
      type: "audio.chunk",
      seq: 1,
      codec: "pcm_s16le",
      sampleRate: 16_000,
      data,
    });
    assert.equal(result.chunks, 1);
    assert.equal(result.bytes, 640);
    assert.equal(result.lastSeq, 1);
    assert.ok(result.rms > 0.1);
    assert.equal(result.shouldAck, true);
  });

  it("rejects empty payload", () => {
    const session = new SpeechSession();
    assert.throws(
      () =>
        session.handle({
          type: "audio.chunk",
          seq: 0,
          codec: "pcm_s16le",
          sampleRate: 16_000,
          data: "",
        }),
      (e: unknown) => e instanceof SpeechIngestError && e.code === "EMPTY_AUDIO",
    );
  });

  it("speech marks toggle speaking", () => {
    const session = new SpeechSession();
    const start = session.handle({ type: "audio.mark", event: "speech_start" });
    assert.equal(start.speaking, true);
    const end = session.handle({ type: "audio.mark", event: "speech_end" });
    assert.equal(end.speaking, false);
  });
});

describe("computePcmS16leRms", () => {
  it("is ~0 for silence", () => {
    const buf = Buffer.alloc(100);
    assert.equal(computePcmS16leRms(buf), 0);
  });
});
