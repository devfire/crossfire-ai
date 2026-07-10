/**
 * Round-scoped speech helpers for REST + live routes.
 * Tracks active SpeechSessions so REST actions can still commit transcripts.
 */

import type { SpeechSession } from "./session.js";

/** roundId → live sessions (one per WS connection). */
const sessionsByRound = new Map<string, Set<SpeechSession>>();

/** roundId → socket that currently owns the mic (audio path). */
const micOwnerByRound = new Map<string, object>();

export function registerSpeechSession(
  roundId: string,
  session: SpeechSession,
): () => void {
  let set = sessionsByRound.get(roundId);
  if (!set) {
    set = new Set();
    sessionsByRound.set(roundId, set);
  }
  set.add(session);
  return () => {
    set?.delete(session);
    if (set && set.size === 0) sessionsByRound.delete(roundId);
  };
}

/** Commit all open STT streams on a round (end_speech / complete via REST or any path). */
export function commitRoundSpeech(roundId: string): void {
  const set = sessionsByRound.get(roundId);
  if (!set) return;
  for (const s of set) {
    try {
      s.commitTranscript();
    } catch {
      /* ignore per-session */
    }
  }
}

export function setPhaseForRound(
  roundId: string,
  phaseId: string | null,
): void {
  const set = sessionsByRound.get(roundId);
  if (!set) return;
  for (const s of set) s.setPhaseId(phaseId);
}

/**
 * First-writer mic lock: only one socket may stream audio per round.
 * Tokenizer is the ws socket object reference.
 */
export function claimMic(roundId: string, owner: object): boolean {
  const current = micOwnerByRound.get(roundId);
  if (current && current !== owner) return false;
  micOwnerByRound.set(roundId, owner);
  return true;
}

export function releaseMic(roundId: string, owner: object): void {
  if (micOwnerByRound.get(roundId) === owner) {
    micOwnerByRound.delete(roundId);
  }
}

export function isMicOwner(roundId: string, owner: object): boolean {
  return micOwnerByRound.get(roundId) === owner;
}

export function hasMicOwner(roundId: string): boolean {
  return micOwnerByRound.has(roundId);
}
