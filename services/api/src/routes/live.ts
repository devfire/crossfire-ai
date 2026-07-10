import type { FastifyInstance } from "fastify";
import {
  WS_PROTOCOL_VERSION,
  type ClientMessage,
  type RoundActionName,
} from "@crossfire/contracts";
import {
  debateEngine,
  IllegalActionError,
  RoundNotFoundError,
} from "../debate/engine.js";
import { SpeechIngestError, SpeechSession } from "../speech/session.js";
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

export async function registerLiveRoutes(app: FastifyInstance): Promise<void> {
  app.get<{ Params: { id: string } }>(
    "/v1/rounds/:id/live",
    { websocket: true },
    (socket, req) => {
      const roundId = req.params.id;
      const speech = new SpeechSession();

      let state;
      try {
        state = debateEngine.get(roundId);
      } catch (e) {
        if (e instanceof RoundNotFoundError) {
          liveHub.send(socket, {
            type: "error",
            eventSeq: 0,
            code: "NOT_FOUND",
            message: e.message,
          });
          socket.close();
          return;
        }
        throw e;
      }

      const unsubscribe = liveHub.subscribe(roundId, socket);

      liveHub.send(socket, {
        type: "hello.ok",
        protocolVersion: WS_PROTOCOL_VERSION,
        eventSeq: liveHub.nextSeq(roundId),
      });
      liveHub.send(socket, {
        type: "round.snapshot",
        eventSeq: liveHub.nextSeq(roundId),
        state,
      });

      const tick = setInterval(() => {
        try {
          const current = debateEngine.get(roundId);
          liveHub.send(socket, {
            type: "clock.tick",
            eventSeq: liveHub.nextSeq(roundId),
            speechMsRemaining: current.clock.speechMsRemaining,
            running: current.clock.running,
            serverTimeMs: current.clock.serverTimeMs,
          });
        } catch {
          /* round gone */
        }
      }, 1000);

      socket.on("message", (raw) => {
        let msg: ClientMessage;
        try {
          msg = JSON.parse(String(raw)) as ClientMessage;
        } catch {
          liveHub.send(socket, {
            type: "error",
            eventSeq: liveHub.nextSeq(roundId),
            code: "BAD_MESSAGE",
            message: "Invalid JSON",
          });
          return;
        }

        try {
          handleClientMessage(roundId, msg, socket, speech);
        } catch (e) {
          if (e instanceof SpeechIngestError) {
            liveHub.send(socket, {
              type: "error",
              eventSeq: liveHub.nextSeq(roundId),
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
          liveHub.send(socket, {
            type: "error",
            eventSeq: liveHub.nextSeq(roundId),
            code,
            message,
          });
        }
      });

      socket.on("close", () => {
        clearInterval(tick);
        unsubscribe();
      });
    },
  );
}

function handleClientMessage(
  roundId: string,
  msg: ClientMessage,
  socket: import("ws").WebSocket,
  speech: SpeechSession,
): void {
  switch (msg.type) {
    case "hello":
      liveHub.send(socket, {
        type: "hello.ok",
        protocolVersion: WS_PROTOCOL_VERSION,
        eventSeq: liveHub.nextSeq(roundId),
      });
      liveHub.send(socket, {
        type: "round.snapshot",
        eventSeq: liveHub.nextSeq(roundId),
        state: debateEngine.get(roundId),
      });
      break;

    case "ping":
      liveHub.send(socket, {
        type: "pong",
        eventSeq: liveHub.nextSeq(roundId),
        clientTimeMs: msg.clientTimeMs,
        serverTimeMs: Date.now(),
      });
      break;

    case "intent": {
      if (msg.name === "correct_transcript") {
        liveHub.send(socket, {
          type: "error",
          eventSeq: liveHub.nextSeq(roundId),
          code: "NOT_IMPLEMENTED",
          message: "correct_transcript requires speech pipeline",
        });
        return;
      }
      if (msg.name === "clock_sync_request") {
        const state = debateEngine.get(roundId);
        liveHub.send(socket, {
          type: "clock.tick",
          eventSeq: liveHub.nextSeq(roundId),
          speechMsRemaining: state.clock.speechMsRemaining,
          running: state.clock.running,
          serverTimeMs: state.clock.serverTimeMs,
        });
        return;
      }
      if (!isRoundAction(msg.name)) {
        liveHub.send(socket, {
          type: "error",
          eventSeq: liveHub.nextSeq(roundId),
          code: "BAD_INTENT",
          message: `Unknown intent ${String(msg.name)}`,
        });
        return;
      }
      const round = debateEngine.apply(roundId, msg.name, {
        side: "side" in msg ? msg.side : undefined,
        ms: "ms" in msg ? msg.ms : undefined,
      });
      liveHub.snapshot(roundId, round);
      break;
    }

    case "audio.chunk":
    case "audio.mark": {
      const result = speech.handle(msg);
      if (result.shouldAck) {
        // Ack only to the producer socket (not broadcast to other viewers).
        liveHub.send(socket, {
          type: "audio.ack",
          eventSeq: liveHub.nextSeq(roundId),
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
      liveHub.send(socket, {
        type: "error",
        eventSeq: liveHub.nextSeq(roundId),
        code: "BAD_MESSAGE",
        message: `Unhandled type`,
      });
    }
  }
}
