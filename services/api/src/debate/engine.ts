import {
  getFormat,
  type CreateRoundRequest,
  type DebateFormatId,
  type RoundActionName,
  type RoundState,
  type Side,
} from "@crossfire/contracts";
import { randomUUID } from "node:crypto";

function defaultNowMs(): number {
  return Date.now();
}

function nowIso(ms: number): string {
  return new Date(ms).toISOString();
}

export class RoundNotFoundError extends Error {
  constructor(id: string) {
    super(`Round not found: ${id}`);
    this.name = "RoundNotFoundError";
  }
}

export class IllegalActionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "IllegalActionError";
  }
}

export type EvictReason =
  | "idle_ttl"
  | "completed_ttl"
  | "max_rounds"
  | "manual";

export interface DebateEngineOptions {
  /** Drop idle (setup/paused/live untouched) rounds after this many ms. Default 2h. */
  idleTtlMs?: number;
  /** Drop completed rounds sooner. Default 30m. */
  completedTtlMs?: number;
  /** Hard cap — LRU of unprotected rounds. Default 100. */
  maxRounds?: number;
  now?: () => number;
  /**
   * Rounds with active live sockets must not be reaped mid-session.
   * Wire to LiveHub.subscriberCount(id) > 0.
   */
  isProtected?: (id: string) => boolean;
  onEvict?: (id: string, reason: EvictReason) => void;
}

interface RoundMeta {
  lastAccessMs: number;
}

/**
 * In-memory debate engine — source of truth for round state (MVP).
 * Rounds are evicted by idle/completed TTL and a hard max-count LRU so
 * long-lived `dev:api` sessions do not accumulate abandoned setup reloads.
 */
export class DebateEngine {
  private rounds = new Map<string, RoundState>();
  private meta = new Map<string, RoundMeta>();
  private idleTtlMs: number;
  private completedTtlMs: number;
  private maxRounds: number;
  private now: () => number;
  private isProtected: (id: string) => boolean;
  private onEvict: (id: string, reason: EvictReason) => void;
  private totalEvicted = 0;

  constructor(opts: DebateEngineOptions = {}) {
    this.idleTtlMs = opts.idleTtlMs ?? 2 * 60 * 60_000;
    this.completedTtlMs = opts.completedTtlMs ?? 30 * 60_000;
    this.maxRounds = opts.maxRounds ?? 100;
    this.now = opts.now ?? defaultNowMs;
    this.isProtected = opts.isProtected ?? (() => false);
    this.onEvict = opts.onEvict ?? (() => undefined);
  }

  /**
   * Rebind lifecycle hooks after construction (singleton + hub wiring).
   * TTLs of 0 disable that policy axis.
   */
  configure(opts: DebateEngineOptions): void {
    if (opts.idleTtlMs !== undefined) this.idleTtlMs = opts.idleTtlMs;
    if (opts.completedTtlMs !== undefined) {
      this.completedTtlMs = opts.completedTtlMs;
    }
    if (opts.maxRounds !== undefined) this.maxRounds = opts.maxRounds;
    if (opts.now) this.now = opts.now;
    if (opts.isProtected) this.isProtected = opts.isProtected;
    if (opts.onEvict) this.onEvict = opts.onEvict;
  }

  create(req: CreateRoundRequest): RoundState {
    this.sweep();
    getFormat(req.format); // validate
    const ms = this.now();
    const ts = nowIso(ms);
    const round: RoundState = {
      id: randomUUID(),
      format: req.format,
      mode: req.mode,
      resolution: req.resolution.trim() || "Untitled resolution",
      status: "setup",
      teams: {
        aff: { side: "aff", label: req.affLabel?.trim() || "Affirmative" },
        neg: { side: "neg", label: req.negLabel?.trim() || "Negative" },
      },
      phaseIndex: -1,
      phaseId: null,
      prep: {
        affMs: getFormat(req.format).prepMs.aff,
        negMs: getFormat(req.format).prepMs.neg,
      },
      clock: {
        speechMsRemaining: null,
        serverTimeMs: ms,
        running: false,
      },
      createdAt: ts,
      updatedAt: ts,
    };
    this.rounds.set(round.id, round);
    this.meta.set(round.id, { lastAccessMs: ms });
    this.enforceMaxRounds();
    return structuredClone(round);
  }

  get(id: string): RoundState {
    const r = this.require(id);
    this.touch(id);
    return structuredClone(this.tickClock(r));
  }

  /** Active round count (tests / /health). */
  size(): number {
    return this.rounds.size;
  }

  stats(): {
    rounds: number;
    evicted: number;
    idleTtlMs: number;
    completedTtlMs: number;
    maxRounds: number;
  } {
    return {
      rounds: this.rounds.size,
      evicted: this.totalEvicted,
      idleTtlMs: this.idleTtlMs,
      completedTtlMs: this.completedTtlMs,
      maxRounds: this.maxRounds,
    };
  }

  listFormats(): DebateFormatId[] {
    return ["pf", "ld", "policy"];
  }

  apply(
    id: string,
    name: RoundActionName,
    opts: { side?: Side; ms?: number } = {},
  ): RoundState {
    const round = this.require(id);
    this.touch(id);
    this.tickClock(round);

    switch (name) {
      case "start_round":
        this.startRound(round);
        break;
      case "start_phase":
      case "next_phase":
        this.advancePhase(round);
        break;
      case "end_speech":
        this.endSpeech(round);
        break;
      case "pause":
        this.pause(round);
        break;
      case "resume":
        this.resume(round);
        break;
      case "use_prep":
        this.usePrep(round, opts.side, opts.ms);
        break;
      case "complete_round":
        this.complete(round);
        break;
      default: {
        const _exhaustive: never = name;
        throw new IllegalActionError(`Unknown action: ${_exhaustive}`);
      }
    }

    round.updatedAt = nowIso(this.now());
    this.rounds.set(id, round);
    return structuredClone(round);
  }

  /**
   * Drop idle/completed rounds past TTL; also enforces maxRounds.
   * Safe to call frequently (create + periodic sweep).
   */
  sweep(nowMs = this.now()): { evicted: string[] } {
    const evicted: string[] = [];
    for (const [id, round] of this.rounds) {
      if (this.isProtected(id)) continue;
      const access = this.meta.get(id)?.lastAccessMs ?? 0;
      const idleFor = nowMs - access;
      if (round.status === "completed") {
        if (this.completedTtlMs > 0 && idleFor >= this.completedTtlMs) {
          this.drop(id, "completed_ttl");
          evicted.push(id);
        }
        continue;
      }
      if (this.idleTtlMs > 0 && idleFor >= this.idleTtlMs) {
        this.drop(id, "idle_ttl");
        evicted.push(id);
      }
    }
    const more = this.enforceMaxRounds(nowMs);
    evicted.push(...more);
    return { evicted };
  }

  /** Force-remove (tests). Respects protection unless force. */
  delete(id: string, force = false): boolean {
    if (!this.rounds.has(id)) return false;
    if (!force && this.isProtected(id)) return false;
    this.drop(id, "manual");
    return true;
  }

  private require(id: string): RoundState {
    const r = this.rounds.get(id);
    if (!r) throw new RoundNotFoundError(id);
    return r;
  }

  private touch(id: string): void {
    this.meta.set(id, { lastAccessMs: this.now() });
  }

  private drop(id: string, reason: EvictReason): void {
    this.rounds.delete(id);
    this.meta.delete(id);
    this.totalEvicted += 1;
    try {
      this.onEvict(id, reason);
    } catch {
      /* hooks must not break engine */
    }
  }

  /**
   * When over maxRounds, drop oldest unprotected rounds preferring completed /
   * setup over live sessions.
   */
  private enforceMaxRounds(nowMs = this.now()): string[] {
    const evicted: string[] = [];
    if (this.maxRounds <= 0) return evicted;
    while (this.rounds.size > this.maxRounds) {
      const victim = this.pickLruVictim(nowMs);
      if (!victim) break;
      this.drop(victim, "max_rounds");
      evicted.push(victim);
    }
    return evicted;
  }

  private pickLruVictim(_nowMs: number): string | null {
    type Cand = { id: string; lastAccessMs: number; rank: number };
    const cands: Cand[] = [];
    for (const [id, round] of this.rounds) {
      if (this.isProtected(id)) continue;
      const rank =
        round.status === "completed"
          ? 0
          : round.status === "setup"
            ? 1
            : round.status === "paused"
              ? 2
              : 3; // live last
      cands.push({
        id,
        lastAccessMs: this.meta.get(id)?.lastAccessMs ?? 0,
        rank,
      });
    }
    if (cands.length === 0) return null;
    cands.sort((a, b) => a.rank - b.rank || a.lastAccessMs - b.lastAccessMs);
    return cands[0]?.id ?? null;
  }

  /** Subtract elapsed time from running speech clock (mutates). */
  private tickClock(round: RoundState): RoundState {
    const ms = this.now();
    if (
      round.clock.running &&
      round.clock.speechMsRemaining !== null &&
      round.status === "live"
    ) {
      const elapsed = ms - round.clock.serverTimeMs;
      round.clock.speechMsRemaining = Math.max(
        0,
        round.clock.speechMsRemaining - elapsed,
      );
      round.clock.serverTimeMs = ms;
      if (round.clock.speechMsRemaining === 0) {
        round.clock.running = false;
      }
    } else {
      round.clock.serverTimeMs = ms;
    }
    return round;
  }

  private startRound(round: RoundState): void {
    if (round.status !== "setup" && round.status !== "paused") {
      if (round.status === "live") return;
      throw new IllegalActionError(`Cannot start_round from ${round.status}`);
    }
    if (round.phaseIndex < 0) {
      this.enterPhase(round, 0);
    }
    round.status = "live";
  }

  private advancePhase(round: RoundState): void {
    if (round.status === "completed") {
      throw new IllegalActionError("Round already completed");
    }
    if (round.status === "paused") {
      throw new IllegalActionError(
        "Cannot advance phase while paused — resume first",
      );
    }
    const format = getFormat(round.format);
    const next = round.phaseIndex + 1;
    if (next >= format.phases.length) {
      this.complete(round);
      return;
    }
    this.enterPhase(round, next);
    round.status = "live";
  }

  private enterPhase(round: RoundState, index: number): void {
    const format = getFormat(round.format);
    const phase = format.phases[index];
    if (!phase) throw new IllegalActionError(`Invalid phase index ${index}`);
    round.phaseIndex = index;
    round.phaseId = phase.id;
    const ms = this.now();
    round.clock = {
      speechMsRemaining: phase.durationMs,
      serverTimeMs: ms,
      running: phase.durationMs !== null,
    };
  }

  private endSpeech(round: RoundState): void {
    // Pause freezes the round; advancing from there was silently un-pausing
    // and skipping a phase (coach interruption reflex footgun).
    if (round.status === "paused") {
      throw new IllegalActionError(
        "Cannot end speech while paused — resume first, then end speech to advance",
      );
    }
    if (round.status !== "live") {
      throw new IllegalActionError("No active speech to end");
    }
    round.clock.running = false;
    round.clock.speechMsRemaining =
      round.clock.speechMsRemaining !== null ? round.clock.speechMsRemaining : 0;
    round.clock.serverTimeMs = this.now();
    // Auto-advance to next phase for smoother live UX.
    this.advancePhase(round);
  }

  private pause(round: RoundState): void {
    if (round.status !== "live") {
      throw new IllegalActionError("Can only pause a live round");
    }
    this.tickClock(round);
    round.clock.running = false;
    round.status = "paused";
  }

  private resume(round: RoundState): void {
    if (round.status !== "paused") {
      throw new IllegalActionError("Can only resume a paused round");
    }
    round.status = "live";
    if (
      round.clock.speechMsRemaining !== null &&
      round.clock.speechMsRemaining > 0
    ) {
      round.clock.running = true;
      round.clock.serverTimeMs = this.now();
    }
  }

  private usePrep(round: RoundState, side?: Side, ms?: number): void {
    if (!side || ms === undefined || ms <= 0) {
      throw new IllegalActionError("use_prep requires side and positive ms");
    }
    if (round.status === "completed" || round.status === "setup") {
      throw new IllegalActionError("Prep not available in this status");
    }
    const key = side === "aff" ? "affMs" : "negMs";
    if (round.prep[key] < ms) {
      throw new IllegalActionError("Insufficient prep time");
    }
    round.prep[key] -= ms;
  }

  private complete(round: RoundState): void {
    round.status = "completed";
    round.clock.running = false;
    round.clock.serverTimeMs = this.now();
  }
}

export const debateEngine = new DebateEngine();
