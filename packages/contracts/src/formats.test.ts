import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { FORMATS, getFormat } from "./formats.js";

describe("formats", () => {
  it("exposes pf, ld, and policy", () => {
    assert.equal(Object.keys(FORMATS).sort().join(","), "ld,pf,policy");
  });

  it("PF constructive is 4 minutes", () => {
    const pf = getFormat("pf");
    const first = pf.phases[0];
    assert.ok(first);
    assert.equal(first.durationMs, 4 * 60_000);
  });

  it("LD AC is 6 minutes and aff", () => {
    const ld = getFormat("ld");
    const ac = ld.phases[0];
    assert.ok(ac);
    assert.equal(ac.id, "1ac");
    assert.equal(ac.durationMs, 6 * 60_000);
    assert.equal(ac.primarySide, "aff");
  });
});
