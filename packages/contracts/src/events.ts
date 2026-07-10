/**
 * Live-round WebSocket protocol (versioned).
 * Single channel: /v1/rounds/:id/live
 */

import type { Claim, RuleFlag, RoundState, RoundActionName, Utterance } from "./round.js";
import type { Side } from "./formats.js";

export const WS_PROTOCOL_VERSION = 1 as const;

/** Client → server */
export type ClientMessage =
  | {
      type: "hello";
      protocolVersion: typeof WS_PROTOCOL_VERSION;
      /** Resume after reconnect. */
      lastEventSeq?: number;
    }
  | {
      type: "audio.chunk";
      seq: number;
      codec: "pcm_s16le" | "opus";
      sampleRate: number;
      /** Base64-encoded audio (MVP). Prefer binary frames later. */
      data: string;
    }
  | {
      type: "audio.mark";
      event: "speech_start" | "speech_end" | "ptt_down" | "ptt_up";
    }
  | {
      type: "intent";
      name: RoundActionName;
      side?: Side;
      ms?: number;
    }
  | {
      type: "intent";
      name: "correct_transcript";
      utteranceId: string;
      text: string;
    }
  | {
      type: "intent";
      name: "clock_sync_request";
    }
  | {
      type: "ping";
      clientTimeMs: number;
    };

/** Server → client */
export type ServerMessage =
  | {
      type: "hello.ok";
      protocolVersion: typeof WS_PROTOCOL_VERSION;
      eventSeq: number;
    }
  | {
      type: "round.snapshot";
      eventSeq: number;
      state: RoundState;
    }
  | {
      type: "transcript.partial";
      eventSeq: number;
      text: string;
      t: number;
    }
  | {
      type: "transcript.final";
      eventSeq: number;
      utterance: Utterance;
    }
  | {
      type: "claim.upsert";
      eventSeq: number;
      claim: Claim;
    }
  | {
      type: "rule.flag";
      eventSeq: number;
      flag: RuleFlag;
    }
  | {
      type: "coach.delta";
      eventSeq: number;
      id: string;
      delta: string;
    }
  | {
      type: "coach.done";
      eventSeq: number;
      id: string;
    }
  | {
      type: "clock.tick";
      eventSeq: number;
      speechMsRemaining: number | null;
      running: boolean;
      serverTimeMs: number;
    }
  | {
      /** Confirms the server ingested audio; used for meters + path health. */
      type: "audio.ack";
      eventSeq: number;
      /** Last client chunk seq accepted. */
      lastSeq: number;
      /** Chunks received on this connection. */
      chunks: number;
      /** Total PCM payload bytes (decoded) on this connection. */
      bytes: number;
      /** RMS of last chunk, 0..1. */
      rms: number;
      /** True while server considers the stream mid-utterance. */
      speaking: boolean;
    }
  | {
      type: "pong";
      eventSeq: number;
      clientTimeMs: number;
      serverTimeMs: number;
    }
  | {
      type: "error";
      eventSeq: number;
      code: string;
      message: string;
    };

export type ServerEventType = ServerMessage["type"];
export type ClientEventType = ClientMessage["type"];
