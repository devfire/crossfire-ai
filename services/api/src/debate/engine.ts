import {
  getFormat,
  type CreateRoundRequest,
  type DebateFormatId,
  type RoundActionName,
  type RoundState,
  type Side,
} from "@crossfire/contracts";
import { randomUUID } from "node:crypto";

function nowIso(): string {
  return new Date().toISOString();
}

function nowMs(): number {
  return Date.now();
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

/** In-memory debate engine — source of truth for round state (MVP). */
export class DebateEngine {
  private rounds = new Map<string, RoundState>();

  create(req: CreateRoundRequest): RoundState {
    getFormat(req.format); // validate
    const ts = nowIso();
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
        serverTimeMs: nowMs(),
        running: false,
      },
      createdAt: ts,
      updatedAt: ts,
    };
    this.rounds.set(round.id, round);
    return structuredClone(round);
  }

  get(id: string): RoundState {
    const r = this.rounds.get(id);
    if (!r) throw new RoundNotFoundError(id);
    return structuredClone(this.tickClock(r));
  }

  listFormats(): DebateFormatId[] {
    return ["pf", "ld", "policy"];
  }

  apply(
    id: string,
    name: RoundActionName,
    opts: { side?: Side; ms?: number } = {},
  ): RoundState {
    const round = this.rounds.get(id);
    if (!round) throw new RoundNotFoundError(id);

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

    round.updatedAt = nowIso();
    this.rounds.set(id, round);
    return structuredClone(round);
  }

  /** Subtract elapsed time from running speech clock (mutates). */
  private tickClock(round: RoundState): RoundState {
    if (
      round.clock.running &&
      round.clock.speechMsRemaining !== null &&
      round.status === "live"
    ) {
      const elapsed = nowMs() - round.clock.serverTimeMs;
      round.clock.speechMsRemaining = Math.max(
        0,
        round.clock.speechMsRemaining - elapsed,
      );
      round.clock.serverTimeMs = nowMs();
      if (round.clock.speechMsRemaining === 0) {
        round.clock.running = false;
      }
    } else {
      round.clock.serverTimeMs = nowMs();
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
    round.clock = {
      speechMsRemaining: phase.durationMs,
      serverTimeMs: nowMs(),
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
    round.clock.serverTimeMs = nowMs();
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
    if (round.clock.speechMsRemaining !== null && round.clock.speechMsRemaining > 0) {
      round.clock.running = true;
      round.clock.serverTimeMs = nowMs();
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
    round.clock.serverTimeMs = nowMs();
  }
}

export const debateEngine = new DebateEngine();
