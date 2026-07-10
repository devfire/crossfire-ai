import type { FastifyInstance } from "fastify";
import type { WebSocket } from "ws";
import {
  WS_PROTOCOL_VERSION,
  type ClientMessage,
  type RoundActionName,
  type RoundState,
} from "@crossfire/contracts";
import {
  debateEngine,
  IllegalActionError,
  RoundNotFoundError,
} from "../debate/engine.js";
import { SpeechIngestError, SpeechSession } from "../speech/session.js";
import {
  claimMic,
  commitRoundSpeech,
  isMicOwner,
  registerSpeechSession,
  releaseMic,
  setPhaseForRound,
} from "../speech/roundSpeech.js";
import { activeSttProviderId } from "../speech/stt/index.js";
import { liveHub } from "../ws/hub.js";

const ROUND_ACTIONS = new Set<RoundActionName>([
  "start_round",
  "start_phase",
  "end_speech",
  "pause",
  "resume",
  "next_phase",
  "use_prep",
  "complete_round",
]);

function isRoundAction(name: string): name is RoundActionName {
  return ROUND_ACTIONS.has(name as RoundActionName);
}

function audioAllowedFor(state: RoundState): boolean {
  return state.status === "live" && state.phaseId !== null;
}

export async function registerLiveRoutes(app: FastifyInstance): Promise<void> {
  // One shared clock fan-out per round — never tick per-socket.
  liveHub.setClockTickProvider((roundId) => {
    try {
      return debateEngine.get(roundId);
    } catch {
      return null;
    }
  });

  app.get<{ Params: { id: string } }>(
    "/v1/rounds/:id/live",
    { websocket: true },
    (socket, req) => {
      const roundId = req.params.id;

      try {
        debateEngine.get(roundId);
      } catch (e) {
        if (e instanceof RoundNotFoundError) {
          liveHub.sendLocal(socket, roundId, {
            type: "error",
            code: "NOT_FOUND",
            message: e.message,
          });
          socket.close();
          return;
        }
        throw e;
      }

      // Speech is per-connection (mic owner path). Transcripts it produces are
      // room-broadcast so coach + projector share the same stream + seq.
      // STT opens lazily on first audio — projector tabs cost no vendor sockets.
      let bootState: RoundState | null = null;
      try {
        bootState = debateEngine.get(roundId);
      } catch {
        /* ignored */
      }

      const speech = new SpeechSession(
        {
          onPartial: (text, tMs) => {
            liveHub.broadcastRoom(roundId, {
              type: "transcript.partial",
              eventSeq: 0,
              text,
              t: tMs,
            });
          },
          onFinal: (utterance) => {
            liveHub.broadcastRoom(roundId, {
              type: "transcript.final",
              eventSeq: 0,
              utterance,
            });
          },
          onError: (code, message) => {
            liveHub.sendLocal(socket, roundId, {
              type: "error",
              code,
              message,
            });
          },
        },
        { allowAudio: bootState ? audioAllowedFor(bootState) : false },
      );

      if (bootState) speech.setPhaseId(bootState.phaseId);

      const unregisterSpeech = registerSpeechSession(roundId, speech);
      const unsubscribe = liveHub.subscribe(roundId, socket);

      socket.on("message", (raw) => {
        let msg: ClientMessage;
        try {
          msg = JSON.parse(String(raw)) as ClientMessage;
        } catch {
          liveHub.sendLocal(socket, roundId, {
            type: "error",
            code: "BAD_MESSAGE",
            message: "Invalid JSON",
          });
          return;
        }

        try {
          handleClientMessage(roundId, msg, socket, speech);
        } catch (e) {
          if (e instanceof SpeechIngestError) {
            liveHub.sendLocal(socket, roundId, {
              type: "error",
              code: e.code,
              message: e.message,
            });
            return;
          }
          const message = e instanceof Error ? e.message : "Unknown error";
          const code =
            e instanceof IllegalActionError
              ? "ILLEGAL_ACTION"
              : e instanceof RoundNotFoundError
                ? "NOT_FOUND"
                : "INTERNAL";
          liveHub.sendLocal(socket, roundId, {
            type: "error",
            code,
            message,
          });
        }
      });

      socket.on("close", () => {
        releaseMic(roundId, socket);
        speech.close();
        unregisterSpeech();
        unsubscribe();
      });
    },
  );
}

function handleClientMessage(
  roundId: string,
  msg: ClientMessage,
  socket: WebSocket,
  speech: SpeechSession,
): void {
  switch (msg.type) {
    case "hello": {
      if (msg.protocolVersion !== WS_PROTOCOL_VERSION) {
        liveHub.sendLocal(socket, roundId, {
          type: "error",
          code: "BAD_PROTOCOL",
          message: `Unsupported protocolVersion ${String(msg.protocolVersion)}; server is ${WS_PROTOCOL_VERSION}`,
        });
        return;
      }

      // Connection-local handshake — no room seq consumption.
      liveHub.sendLocal(socket, roundId, {
        type: "hello.ok",
        protocolVersion: WS_PROTOCOL_VERSION,
      });

      const last = msg.lastEventSeq;
      if (typeof last === "number" && last > 0) {
        liveHub.replaySince(roundId, last, socket);
      }

      // Authoritative converge. Connection-local so joining a projector tab
      // does not invent a hole in the coach tab's room sequence.
      const state = debateEngine.get(roundId);
      speech.setPhaseId(state.phaseId);
      speech.allowAudio(audioAllowedFor(state));
      liveHub.sendLocal(socket, roundId, {
        type: "round.snapshot",
        state,
      });
      break;
    }

    case "ping":
      liveHub.sendLocal(socket, roundId, {
        type: "pong",
        clientTimeMs: msg.clientTimeMs,
        serverTimeMs: Date.now(),
      });
      break;

    case "intent": {
      if (msg.name === "correct_transcript") {
        liveHub.sendLocal(socket, roundId, {
          type: "error",
          code: "NOT_IMPLEMENTED",
          message: "correct_transcript persistence not yet implemented",
        });
        return;
      }
      if (msg.name === "clock_sync_request") {
        // Room event: multi-view stays aligned with a shared seq.
        // Not stored in replay history (see LiveHub.REPLAYABLE).
        const state = debateEngine.get(roundId);
        liveHub.broadcastRoom(roundId, {
          type: "clock.tick",
          eventSeq: 0,
          speechMsRemaining: state.clock.speechMsRemaining,
          running: state.clock.running,
          serverTimeMs: state.clock.serverTimeMs,
        });
        return;
      }
      if (!isRoundAction(msg.name)) {
        liveHub.sendLocal(socket, roundId, {
          type: "error",
          code: "BAD_INTENT",
          message: `Unknown intent ${String(msg.name)}`,
        });
        return;
      }

      if (msg.name === "end_speech" || msg.name === "complete_round") {
        speech.commitTranscript();
        commitRoundSpeech(roundId);
      }

      const round = debateEngine.apply(roundId, msg.name, {
        side: "side" in msg ? msg.side : undefined,
        ms: "ms" in msg ? msg.ms : undefined,
      });
      setPhaseForRound(roundId, round.phaseId);
      speech.allowAudio(audioAllowedFor(round));
      // State mutations are room-shared (all tabs see same advance order).
      liveHub.snapshot(roundId, round);
      break;
    }

    case "audio.chunk":
    case "audio.mark": {
      // First-writer mic lock: only one socket may stream audio per round.
      if (msg.type === "audio.chunk" || msg.event === "speech_start" || msg.event === "ptt_down") {
        if (!isMicOwner(roundId, socket) && !claimMic(roundId, socket)) {
          liveHub.sendLocal(socket, roundId, {
            type: "error",
            code: "MIC_TAKEN",
            message:
              "Another client already owns the microphone for this round",
          });
          return;
        }
      }

      const result = speech.handle(msg);
      if (result.shouldAck) {
        // Strictly connection-local — must not advance room eventSeq.
        liveHub.sendLocal(socket, roundId, {
          type: "audio.ack",
          lastSeq: result.lastSeq,
          chunks: result.chunks,
          bytes: result.bytes,
          rms: result.rms,
          speaking: result.speaking,
        });
      }
      break;
    }

    default: {
      liveHub.sendLocal(socket, roundId, {
        type: "error",
        code: "BAD_MESSAGE",
        message: `Unhandled type`,
      });
    }
  }
}

// keep import for health/debug surface consistency
void activeSttProviderId;
