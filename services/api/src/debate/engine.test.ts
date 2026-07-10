import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DebateEngine, IllegalActionError } from "./engine.js";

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

  it("end_speech while paused is illegal and leaves state unchanged", () => {
    const engine = new DebateEngine();
    const created = engine.create({
      format: "ld",
      mode: "coach",
      resolution: "R",
    });
    engine.apply(created.id, "start_round");
    const paused = engine.apply(created.id, "pause");
    assert.equal(paused.status, "paused");
    assert.equal(paused.phaseId, "1ac");
    assert.equal(paused.clock.running, false);
    assert.equal(paused.clock.speechMsRemaining, 6 * 60_000);

    assert.throws(
      () => engine.apply(created.id, "end_speech"),
      (e: unknown) =>
        e instanceof IllegalActionError &&
        e.message.includes("paused"),
    );

    const still = engine.get(created.id);
    assert.equal(still.status, "paused");
    assert.equal(still.phaseId, "1ac");
    assert.equal(still.clock.running, false);
    assert.equal(still.clock.speechMsRemaining, 6 * 60_000);
  });

  it("resume then end_speech advances phase after a pause", () => {
    const engine = new DebateEngine();
    const created = engine.create({
      format: "ld",
      mode: "coach",
      resolution: "R",
    });
    engine.apply(created.id, "start_round");
    engine.apply(created.id, "pause");
    const resumed = engine.apply(created.id, "resume");
    assert.equal(resumed.status, "live");
    assert.equal(resumed.phaseId, "1ac");
    assert.equal(resumed.clock.running, true);

    const next = engine.apply(created.id, "end_speech");
    assert.equal(next.status, "live");
    assert.equal(next.phaseId, "cx_1");
    assert.equal(next.clock.speechMsRemaining, 3 * 60_000);
    assert.equal(next.clock.running, true);
  });
});
