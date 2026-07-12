import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import {
  SpeechSession,
  SpeechIngestError,
  computePcmS16leRms,
} from "./session.js";
import { MockSttProvider, setSttProviderForTests } from "./stt/index.js";
import type { Utterance } from "@crossfire/contracts";

function pcmBase64(samples: number[], amplitude = 16000): string {
  const buf = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i] ?? 0));
    buf.writeInt16LE(Math.round(v * amplitude), i * 2);
  }
  return buf.toString("base64");
}

function silentBase64(n = 320): string {
  return Buffer.alloc(n * 2).toString("base64");
}

describe("SpeechSession", () => {
  before(() => {
    // Pin mock STT regardless of STT_PROVIDER env (e.g. nova-sonic in .env).
    setSttProviderForTests(new MockSttProvider());
  });
  after(() => {
    setSttProviderForTests(null);
  });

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

  it("clears speaking after sustained silent chunks", () => {
    const session = new SpeechSession({
      onPartial: () => {},
      onFinal: () => {},
      onError: () => {},
    });
    const loud = pcmBase64(Array.from({ length: 320 }, () => 0.5));
    const first = session.handle({
      type: "audio.chunk",
      seq: 1,
      codec: "pcm_s16le",
      sampleRate: 16_000,
      data: loud,
    });
    assert.equal(first.speaking, true);

    let last = first;
    for (let seq = 2; seq <= 10; seq++) {
      last = session.handle({
        type: "audio.chunk",
        seq,
        codec: "pcm_s16le",
        sampleRate: 16_000,
        data: silentBase64(),
      });
    }
    assert.equal(last.speaking, false);
    session.close();
  });

  it("rejects audio when allowAudio is false", () => {
    const session = new SpeechSession(
      {
        onPartial: () => {},
        onFinal: () => {},
        onError: () => {},
      },
      { allowAudio: false },
    );
    assert.throws(
      () =>
        session.handle({
          type: "audio.chunk",
          seq: 1,
          codec: "pcm_s16le",
          sampleRate: 16_000,
          data: silentBase64(),
        }),
      (e: unknown) =>
        e instanceof SpeechIngestError && e.code === "AUDIO_NOT_ALLOWED",
    );
    session.close();
  });

  it("mock STT emits final on speech_end after energetic chunks", async () => {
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
    assert.ok(finals.length >= 1, "expected mock final utterance");
    assert.equal(finals[0]?.phaseId, "1ac");
    assert.ok((finals[0]?.text.length ?? 0) > 10);
    assert.ok(partials.length >= 1, "expected partial growth");
    session.close();
  });

  it("mock STT does not invent finals for silence-only utterances", () => {
    const finals: Utterance[] = [];
    const session = new SpeechSession({
      onPartial: () => {},
      onFinal: (u) => finals.push(u),
      onError: () => {},
    });
    session.handle({ type: "audio.mark", event: "speech_start" });
    for (let seq = 1; seq <= 6; seq++) {
      session.handle({
        type: "audio.chunk",
        seq,
        codec: "pcm_s16le",
        sampleRate: 16_000,
        data: silentBase64(),
      });
    }
    session.handle({ type: "audio.mark", event: "speech_end" });
    assert.equal(finals.length, 0);
    session.close();
  });
});

describe("computePcmS16leRms", () => {
  it("is ~0 for silence", () => {
    const buf = Buffer.alloc(100);
    assert.equal(computePcmS16leRms(buf), 0);
  });
});
