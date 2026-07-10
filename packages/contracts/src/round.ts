import type { DebateFormatId, DebateMode, Side } from "./formats.js";

export type RoundStatus = "setup" | "live" | "paused" | "completed";

export interface TeamInfo {
  side: Side;
  label: string;
}

export interface PrepState {
  affMs: number;
  negMs: number;
}

export interface ClockState {
  /** Remaining ms for the active speech/crossfire clock; null if idle. */
  speechMsRemaining: number | null;
  /** Server timestamp (ms since epoch) when this clock snapshot was taken. */
  serverTimeMs: number;
  running: boolean;
}

export interface RoundState {
  id: string;
  format: DebateFormatId;
  mode: DebateMode;
  resolution: string;
  status: RoundStatus;
  teams: { aff: TeamInfo; neg: TeamInfo };
  /** Index into format.phases; -1 before first phase starts. */
  phaseIndex: number;
  phaseId: string | null;
  prep: PrepState;
  clock: ClockState;
  createdAt: string;
  updatedAt: string;
}

export interface CreateRoundRequest {
  format: DebateFormatId;
  mode: DebateMode;
  resolution: string;
  affLabel?: string;
  negLabel?: string;
}

export interface CreateRoundResponse {
  round: RoundState;
}

export type RoundActionName =
  | "start_round"
  | "start_phase"
  | "end_speech"
  | "pause"
  | "resume"
  | "next_phase"
  | "use_prep"
  | "complete_round";

export interface RoundActionRequest {
  name: RoundActionName;
  /** For use_prep: which side spends prep. */
  side?: Side;
  /** For use_prep: milliseconds to deduct. */
  ms?: number;
}

export interface RoundActionResponse {
  round: RoundState;
}

export type RuleSeverity = "info" | "warn" | "error";

export interface RuleFlag {
  id: string;
  code: string;
  severity: RuleSeverity;
  message: string;
  phaseId: string | null;
  createdAt: string;
}

export interface Utterance {
  id: string;
  phaseId: string | null;
  text: string;
  t0Ms: number;
  t1Ms: number;
  speakerSide?: Side;
  isFinal: boolean;
}

export interface Claim {
  id: string;
  phaseId: string | null;
  side: Side;
  tag: string;
  text: string;
  parentId?: string;
  createdAt: string;
}
