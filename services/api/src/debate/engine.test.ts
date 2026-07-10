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

  it("evicts idle rounds past TTL and never protected ones", () => {
    let t = 1_000_000;
    const protectedIds = new Set<string>();
    const dropped: string[] = [];
    const engine = new DebateEngine({
      now: () => t,
      idleTtlMs: 1_000,
      completedTtlMs: 500,
      maxRounds: 100,
      isProtected: (id) => protectedIds.has(id),
      onEvict: (id) => dropped.push(id),
    });

    const a = engine.create({ format: "pf", mode: "coach", resolution: "A" });
    const b = engine.create({ format: "pf", mode: "coach", resolution: "B" });
    protectedIds.add(b.id);

    t += 1_001;
    const { evicted } = engine.sweep();
    assert.ok(evicted.includes(a.id));
    assert.ok(!evicted.includes(b.id));
    assert.throws(() => engine.get(a.id));
    assert.equal(engine.get(b.id).resolution, "B");
    assert.ok(dropped.includes(a.id));
  });

  it("enforces maxRounds with LRU preferring setup/completed", () => {
    let t = 0;
    const engine = new DebateEngine({
      now: () => t,
      idleTtlMs: 0,
      completedTtlMs: 0,
      maxRounds: 2,
    });

    t = 1;
    const a = engine.create({ format: "pf", mode: "coach", resolution: "A" });
    t = 2;
    const b = engine.create({ format: "pf", mode: "coach", resolution: "B" });
    t = 3;
    const c = engine.create({ format: "pf", mode: "coach", resolution: "C" });

    assert.equal(engine.size(), 2);
    assert.throws(() => engine.get(a.id), /not found/i);
    assert.equal(engine.get(b.id).id, b.id);
    assert.equal(engine.get(c.id).id, c.id);
  });

  it("completed TTL is shorter than idle when both apply", () => {
    let t = 0;
    const engine = new DebateEngine({
      now: () => t,
      idleTtlMs: 10_000,
      completedTtlMs: 1_000,
      maxRounds: 50,
    });
    const r = engine.create({ format: "ld", mode: "coach", resolution: "R" });
    engine.apply(r.id, "start_round");
    engine.apply(r.id, "complete_round");
    t = 1_001;
    engine.sweep();
    assert.throws(() => engine.get(r.id));
  });
});
