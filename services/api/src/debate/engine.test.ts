import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DebateEngine } from "./engine.js";

describe("DebateEngine", () => {
  it("creates a PF round in setup", () => {
    const engine = new DebateEngine();
    const round = engine.create({
      format: "pf",
      mode: "coach",
      resolution: "Resolved: test",
    });
    assert.equal(round.status, "setup");
    assert.equal(round.phaseIndex, -1);
    assert.equal(round.format, "pf");
  });

  it("starts into first phase with running clock", () => {
    const engine = new DebateEngine();
    const created = engine.create({
      format: "ld",
      mode: "coach",
      resolution: "Value: justice",
    });
    const live = engine.apply(created.id, "start_round");
    assert.equal(live.status, "live");
    assert.equal(live.phaseId, "1ac");
    assert.equal(live.clock.speechMsRemaining, 6 * 60_000);
    assert.equal(live.clock.running, true);
  });

  it("end_speech advances phase", () => {
    const engine = new DebateEngine();
    const created = engine.create({
      format: "ld",
      mode: "spar",
      resolution: "R",
    });
    engine.apply(created.id, "start_round");
    const next = engine.apply(created.id, "end_speech");
    assert.equal(next.phaseId, "cx_1");
  });

  it("use_prep deducts time", () => {
    const engine = new DebateEngine();
    const created = engine.create({
      format: "pf",
      mode: "coach",
      resolution: "R",
    });
    engine.apply(created.id, "start_round");
    const after = engine.apply(created.id, "use_prep", {
      side: "aff",
      ms: 30_000,
    });
    assert.equal(after.prep.affMs, 3 * 60_000 - 30_000);
  });
});
