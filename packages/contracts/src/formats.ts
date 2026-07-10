/** High-school debate format identifiers and speech order definitions. */

export type DebateFormatId = "pf" | "ld" | "policy";

export type DebateMode = "coach" | "spar";

export type Side = "aff" | "neg";

export type PhaseKind = "speech" | "crossfire" | "prep" | "break";

export interface PhaseDefinition {
  id: string;
  label: string;
  kind: PhaseKind;
  /** Speaking / asking side for this phase when fixed by format rules. */
  primarySide?: Side;
  /** Duration in milliseconds; null = untimed / manual. */
  durationMs: number | null;
  /** Who may start questions in CX / crossfire. */
  questionerSide?: Side;
}

export interface FormatDefinition {
  id: DebateFormatId;
  name: string;
  phases: PhaseDefinition[];
  prepMs: { aff: number; neg: number };
}

/** Public Forum (NSDA-style times). */
export const PUBLIC_FORUM: FormatDefinition = {
  id: "pf",
  name: "Public Forum",
  prepMs: { aff: 3 * 60_000, neg: 3 * 60_000 },
  phases: [
    { id: "constructive_1", label: "1st Constructive", kind: "speech", durationMs: 4 * 60_000 },
    { id: "constructive_2", label: "2nd Constructive", kind: "speech", durationMs: 4 * 60_000 },
    { id: "crossfire_1", label: "Crossfire", kind: "crossfire", durationMs: 3 * 60_000 },
    { id: "rebuttal_1", label: "1st Rebuttal", kind: "speech", durationMs: 4 * 60_000 },
    { id: "rebuttal_2", label: "2nd Rebuttal", kind: "speech", durationMs: 4 * 60_000 },
    { id: "crossfire_2", label: "Crossfire", kind: "crossfire", durationMs: 3 * 60_000 },
    { id: "summary_1", label: "1st Summary", kind: "speech", durationMs: 3 * 60_000 },
    { id: "summary_2", label: "2nd Summary", kind: "speech", durationMs: 3 * 60_000 },
    { id: "grand_crossfire", label: "Grand Crossfire", kind: "crossfire", durationMs: 3 * 60_000 },
    { id: "final_focus_1", label: "1st Final Focus", kind: "speech", durationMs: 2 * 60_000 },
    { id: "final_focus_2", label: "2nd Final Focus", kind: "speech", durationMs: 2 * 60_000 },
  ],
};

/** Lincoln-Douglas. */
export const LINCOLN_DOUGLAS: FormatDefinition = {
  id: "ld",
  name: "Lincoln-Douglas",
  prepMs: { aff: 4 * 60_000, neg: 4 * 60_000 },
  phases: [
    { id: "1ac", label: "AC", kind: "speech", primarySide: "aff", durationMs: 6 * 60_000 },
    {
      id: "cx_1",
      label: "CX (Neg questions Aff)",
      kind: "crossfire",
      primarySide: "aff",
      questionerSide: "neg",
      durationMs: 3 * 60_000,
    },
    { id: "1nc", label: "NC", kind: "speech", primarySide: "neg", durationMs: 7 * 60_000 },
    {
      id: "cx_2",
      label: "CX (Aff questions Neg)",
      kind: "crossfire",
      primarySide: "neg",
      questionerSide: "aff",
      durationMs: 3 * 60_000,
    },
    { id: "1ar", label: "1AR", kind: "speech", primarySide: "aff", durationMs: 4 * 60_000 },
    { id: "nr", label: "NR", kind: "speech", primarySide: "neg", durationMs: 6 * 60_000 },
    { id: "2ar", label: "2AR", kind: "speech", primarySide: "aff", durationMs: 3 * 60_000 },
  ],
};

/** Policy / CX — abbreviated phase list for MVP timers. */
export const POLICY: FormatDefinition = {
  id: "policy",
  name: "Policy Debate",
  prepMs: { aff: 8 * 60_000, neg: 8 * 60_000 },
  phases: [
    { id: "1ac", label: "1AC", kind: "speech", primarySide: "aff", durationMs: 8 * 60_000 },
    {
      id: "cx_1",
      label: "CX (Neg → 1A)",
      kind: "crossfire",
      questionerSide: "neg",
      durationMs: 3 * 60_000,
    },
    { id: "1nc", label: "1NC", kind: "speech", primarySide: "neg", durationMs: 8 * 60_000 },
    {
      id: "cx_2",
      label: "CX (Aff → 1N)",
      kind: "crossfire",
      questionerSide: "aff",
      durationMs: 3 * 60_000,
    },
    { id: "2ac", label: "2AC", kind: "speech", primarySide: "aff", durationMs: 8 * 60_000 },
    {
      id: "cx_3",
      label: "CX (Neg → 2A)",
      kind: "crossfire",
      questionerSide: "neg",
      durationMs: 3 * 60_000,
    },
    { id: "2nc", label: "2NC", kind: "speech", primarySide: "neg", durationMs: 8 * 60_000 },
    {
      id: "cx_4",
      label: "CX (Aff → 2N)",
      kind: "crossfire",
      questionerSide: "aff",
      durationMs: 3 * 60_000,
    },
    { id: "1nr", label: "1NR", kind: "speech", primarySide: "neg", durationMs: 5 * 60_000 },
    { id: "1ar", label: "1AR", kind: "speech", primarySide: "aff", durationMs: 5 * 60_000 },
    { id: "2nr", label: "2NR", kind: "speech", primarySide: "neg", durationMs: 5 * 60_000 },
    { id: "2ar", label: "2AR", kind: "speech", primarySide: "aff", durationMs: 5 * 60_000 },
  ],
};

export const FORMATS: Record<DebateFormatId, FormatDefinition> = {
  pf: PUBLIC_FORUM,
  ld: LINCOLN_DOUGLAS,
  policy: POLICY,
};

export function getFormat(id: DebateFormatId): FormatDefinition {
  return FORMATS[id];
}
