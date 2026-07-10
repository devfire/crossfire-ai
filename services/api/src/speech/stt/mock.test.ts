import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MockSttProvider } from "./mock.js";

function tonePcm(samples = 320, amplitude = 0.4): Buffer {
  const buf = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    buf.writeInt16LE(Math.round(amplitude * 32767), i * 2);
  }
  return buf;
}

describe("MockSttProvider", () => {
  it("streams partials and a final only with energy", () => {
    const partials: string[] = [];
    const finals: string[] = [];
    const stream = new MockSttProvider().open({
      onPartial: (p) => partials.push(p.text),
      onFinal: (f) => finals.push(f.text),
      onError: () => {},
    });

    stream.mark("speech_start");
    const pcm = tonePcm();
    for (let i = 0; i < 10; i++) {
      stream.write({
        seq: i + 1,
        sampleRate: 16_000,
        dataBase64: pcm.toString("base64"),
        pcm,
        rms: 0.4,
      });
    }
    stream.mark("speech_end");
    assert.ok(partials.length >= 1);
    assert.equal(finals.length, 1);
    assert.ok(finals[0] && finals[0].length > 0);
    stream.close();
  });

  it("ignores silence fills", () => {
    const partials: string[] = [];
    const finals: string[] = [];
    const stream = new MockSttProvider().open({
      onPartial: (p) => partials.push(p.text),
      onFinal: (f) => finals.push(f.text),
      onError: () => {},
    });
    stream.mark("speech_start");
    const silence = Buffer.alloc(640);
    for (let i = 0; i < 10; i++) {
      stream.write({
        seq: i + 1,
        sampleRate: 16_000,
        dataBase64: silence.toString("base64"),
        pcm: silence,
        rms: 0,
      });
    }
    stream.mark("speech_end");
    assert.equal(partials.length, 0);
    assert.equal(finals.length, 0);
    stream.close();
  });
});
