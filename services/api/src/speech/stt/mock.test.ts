import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MockSttProvider } from "./mock.js";

describe("MockSttProvider", () => {
  it("streams partials and a final", () => {
    const partials: string[] = [];
    const finals: string[] = [];
    const stream = new MockSttProvider().open({
      onPartial: (p) => partials.push(p.text),
      onFinal: (f) => finals.push(f.text),
      onError: () => {},
    });

    stream.mark("speech_start");
    const pcm = Buffer.alloc(640);
    for (let i = 0; i < 10; i++) {
      stream.write({
        seq: i + 1,
        sampleRate: 16_000,
        dataBase64: pcm.toString("base64"),
        pcm,
      });
    }
    stream.mark("speech_end");
    assert.ok(partials.length >= 1);
    assert.equal(finals.length, 1);
    assert.ok(finals[0] && finals[0].length > 0);
    stream.close();
  });
});
