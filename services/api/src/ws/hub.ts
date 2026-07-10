import type { ServerMessage, RoundState } from "@crossfire/contracts";
import type { WebSocket } from "ws";

interface Client {
  socket: WebSocket;
  roundId: string;
}

/**
 * Per-round fan-out for live WS events.
 * API process is the authority; FE only renders these messages.
 */
export class LiveHub {
  private clients = new Set<Client>();
  private seqByRound = new Map<string, number>();

  nextSeq(roundId: string): number {
    const n = (this.seqByRound.get(roundId) ?? 0) + 1;
    this.seqByRound.set(roundId, n);
    return n;
  }

  subscribe(roundId: string, socket: WebSocket): () => void {
    const client: Client = { roundId, socket };
    this.clients.add(client);
    return () => {
      this.clients.delete(client);
    };
  }

  send(socket: WebSocket, message: ServerMessage): void {
    if (socket.readyState === socket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  }

  broadcast(roundId: string, message: ServerMessage): void {
    for (const c of this.clients) {
      if (c.roundId === roundId) {
        this.send(c.socket, message);
      }
    }
  }

  snapshot(roundId: string, state: RoundState): void {
    this.broadcast(roundId, {
      type: "round.snapshot",
      eventSeq: this.nextSeq(roundId),
      state,
    });
  }

  clockTick(roundId: string, state: RoundState): void {
    this.broadcast(roundId, {
      type: "clock.tick",
      eventSeq: this.nextSeq(roundId),
      speechMsRemaining: state.clock.speechMsRemaining,
      running: state.clock.running,
      serverTimeMs: state.clock.serverTimeMs,
    });
  }
}

export const liveHub = new LiveHub();
