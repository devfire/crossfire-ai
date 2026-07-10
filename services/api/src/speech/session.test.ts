import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  SpeechSession,
  SpeechIngestError,
  computePcmS16leRms,
} from "./session.js";
import type { Utterance } from "@crossfire/contracts";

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
    const session = new SpeechSession({
      onPartial: () => {},
      onFinal: () => {},
      onError: () => {},
    });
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
    session.close();
  });

  it("rejects empty payload", () => {
    const session = new SpeechSession({
      onPartial: () => {},
      onFinal: () => {},
      onError: () => {},
    });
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
    session.close();
  });

  it("speech marks toggle speaking", () => {
    const session = new SpeechSession({
      onPartial: () => {},
      onFinal: () => {},
      onError: () => {},
    });
    const start = session.handle({ type: "audio.mark", event: "speech_start" });
    assert.equal(start.speaking, true);
    const end = session.handle({ type: "audio.mark", event: "speech_end" });
    assert.equal(end.speaking, false);
    session.close();
  });

  it("mock STT emits final on speech_end after chunks", async () => {
    const finals: Utterance[] = [];
    const partials: string[] = [];
    const session = new SpeechSession({
      onPartial: (t) => partials.push(t),
      onFinal: (u) => finals.push(u),
      onError: () => {},
    });
    session.setPhaseId("1ac");
    session.handle({ type: "audio.mark", event: "speech_start" });
    const data = pcmBase64(Array.from({ length: 320 }, () => 0.4));
    for (let seq = 1; seq <= 8; seq++) {
      session.handle({
        type: "audio.chunk",
        seq,
        codec: "pcm_s16le",
        sampleRate: 16_000,
        data,
      });
    }
    session.handle({ type: "audio.mark", event: "speech_end" });
    // mock finales synchronously
    assert.ok(finals.length >= 1, "expected mock final utterance");
    assert.equal(finals[0]?.phaseId, "1ac");
    assert.ok((finals[0]?.text.length ?? 0) > 10);
    assert.ok(partials.length >= 1, "expected partial growth");
    session.close();
  });
});

describe("computePcmS16leRms", () => {
  it("is ~0 for silence", () => {
    const buf = Buffer.alloc(100);
    assert.equal(computePcmS16leRms(buf), 0);
  });
});
