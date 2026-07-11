import type { ServerMessage, RoundState } from "@crossfire/contracts";
import type { WebSocket } from "ws";

/** Distributive omit — plain Omit collapses ServerMessage unions to shared keys only. */
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never;

/** Outbound payload where eventSeq may be filled by the hub. */
export type OutboundServerMessage =
  | ServerMessage
  | (DistributiveOmit<ServerMessage, "eventSeq"> & { eventSeq?: number });

interface Client {
  socket: WebSocket;
  roundId: string;
}

/** Recent room event kept for reconnect replay. */
export interface RoomEventRecord {
  eventSeq: number;
  message: ServerMessage;
}

const ROOM_HISTORY_LIMIT = 256;

/**
 * Events kept for reconnect replay. Excludes high-frequency clock.tick so
 * ~4 minutes of ticks cannot push out transcript finals / snapshots.
 * Clients converge clock via the next live tick or snapshot.
 */
const HISTORY_TYPES = new Set<ServerMessage["type"]>([
  "round.snapshot",
  "transcript.partial",
  "transcript.final",
  "claim.upsert",
  "rule.flag",
  "coach.delta",
  "coach.done",
]);

/**
 * Per-round fan-out for live WS events.
 *
 * Sequencing model:
 * - `eventSeq` is a **room** sequence: shared by all sockets on a round.
 * - Only room/broadcast events advance it. Every subscriber observes the same
 *   contiguous stream (no gaps from private heartbeats).
 * - Connection-local replies (audio.ack, pong, per-socket errors) stamp the
 *   **current** room seq without consuming numbers, so multi-tab views stay
 *   consistent and lastEventSeq remains meaningful for resume.
 * - Clock ticks are hub-owned (one interval per round), not per-socket.
 */
export class LiveHub {
  private clients = new Set<Client>();
  private roomSeqByRound = new Map<string, number>();
  private historyByRound = new Map<string, RoomEventRecord[]>();
  private clockTimers = new Map<string, ReturnType<typeof setInterval>>();
  private clockTickProvider: ((roundId: string) => RoundState | null) | null =
    null;

  /**
   * Register how to pull clock state for the shared heartbeat.
   * Called from live routes so the hub does not import the debate engine.
   */
  setClockTickProvider(
    provider: (roundId: string) => RoundState | null,
  ): void {
    this.clockTickProvider = provider;
  }

  /** Current room sequence without advancing. */
  currentRoomSeq(roundId: string): number {
    return this.roomSeqByRound.get(roundId) ?? 0;
  }

  /** Advance room sequence (room/broadcast events only). */
  nextRoomSeq(roundId: string): number {
    const n = this.currentRoomSeq(roundId) + 1;
    this.roomSeqByRound.set(roundId, n);
    return n;
  }

  /**
   * @deprecated Prefer nextRoomSeq / stamp for clarity.
   * Kept as alias so transitional call sites still compile if any remain.
   */
  nextSeq(roundId: string): number {
    return this.nextRoomSeq(roundId);
  }

  subscribe(roundId: string, socket: WebSocket): () => void {
    const client: Client = { roundId, socket };
    this.clients.add(client);
    this.ensureClockTimer(roundId);
    return () => {
      this.clients.delete(client);
      if (!this.hasSubscribers(roundId)) {
        this.stopClockTimer(roundId);
      }
    };
  }

  /** Subscriber count for a round (tests / diagnostics). */
  subscriberCount(roundId: string): number {
    let n = 0;
    for (const c of this.clients) {
      if (c.roundId === roundId) n += 1;
    }
    return n;
  }

  send(socket: WebSocket, message: ServerMessage): void {
    if (socket.readyState === socket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  }

  /**
   * Connection-local reply: does **not** advance room `eventSeq`.
   * Stamps the latest room seq so clients still have a "as of" watermark,
   * without creating holes for other tabs.
   */
  sendLocal(
    socket: WebSocket,
    roundId: string,
    message: OutboundServerMessage,
  ): void {
    const existing =
      "eventSeq" in message && typeof message.eventSeq === "number"
        ? message.eventSeq
        : undefined;
    const stamped = {
      ...message,
      eventSeq: existing && existing > 0 ? existing : this.currentRoomSeq(roundId),
    } as ServerMessage;
    this.send(socket, stamped);
  }

  /**
   * Broadcast a room event. Assigns next room seq if missing, stores history,
   * and fans out to every subscriber of the round.
   */
  broadcastRoom(roundId: string, message: OutboundServerMessage): number {
    const existing =
      "eventSeq" in message && typeof message.eventSeq === "number"
        ? message.eventSeq
        : undefined;
    const eventSeq =
      existing && existing > 0 ? existing : this.nextRoomSeq(roundId);
    const full = { ...message, eventSeq } as ServerMessage;
    this.pushHistory(roundId, eventSeq, full);
    for (const c of this.clients) {
      if (c.roundId === roundId) {
        this.send(c.socket, full);
      }
    }
    return eventSeq;
  }

  /** @deprecated Prefer broadcastRoom — keeps old name as alias. */
  broadcast(roundId: string, message: ServerMessage): void {
    this.broadcastRoom(roundId, message);
  }

  snapshot(roundId: string, state: RoundState): void {
    this.broadcastRoom(roundId, {
      type: "round.snapshot",
      eventSeq: 0, // filled by broadcastRoom
      state,
    });
  }

  /**
   * Replay room events with eventSeq > afterSeq to one socket.
   * Returns how many events were replayed.
   */
  replaySince(roundId: string, afterSeq: number, socket: WebSocket): number {
    const history = this.historyByRound.get(roundId) ?? [];
    let n = 0;
    for (const rec of history) {
      if (rec.eventSeq > afterSeq) {
        this.send(socket, rec.message);
        n += 1;
      }
    }
    return n;
  }

  /** Room events still buffered for this round. */
  historySize(roundId: string): number {
    return this.historyByRound.get(roundId)?.length ?? 0;
  }

  /**
   * Drop sequencing / history / clock for a round after DebateEngine eviction.
   * Does not close active sockets (protected rounds skip eviction).
   */
  forgetRound(roundId: string): void {
    this.roomSeqByRound.delete(roundId);
    this.historyByRound.delete(roundId);
    this.stopClockTimer(roundId);
  }

  /** Round ids currently holding room state (diagnostics). */
  trackedRoundIds(): string[] {
    const ids = new Set<string>();
    for (const id of this.roomSeqByRound.keys()) ids.add(id);
    for (const id of this.historyByRound.keys()) ids.add(id);
    for (const id of this.clockTimers.keys()) ids.add(id);
    return [...ids];
  }

  private pushHistory(
    roundId: string,
    eventSeq: number,
    message: ServerMessage,
  ): void {
    if (!HISTORY_TYPES.has(message.type)) return;
    const list = this.historyByRound.get(roundId) ?? [];
    list.push({ eventSeq, message });
    while (list.length > ROOM_HISTORY_LIMIT) list.shift();
    this.historyByRound.set(roundId, list);
  }

  private hasSubscribers(roundId: string): boolean {
    for (const c of this.clients) {
      if (c.roundId === roundId) return true;
    }
    return false;
  }

  private ensureClockTimer(roundId: string): void {
    if (this.clockTimers.has(roundId)) return;
    const timer = setInterval(() => {
      if (!this.hasSubscribers(roundId)) {
        this.stopClockTimer(roundId);
        return;
      }
      const provider = this.clockTickProvider;
      if (!provider) return;
      try {
        const state = provider(roundId);
        if (!state) return;
        this.broadcastRoom(roundId, {
          type: "clock.tick",
          eventSeq: 0,
          speechMsRemaining: state.clock.speechMsRemaining,
          running: state.clock.running,
          serverTimeMs: state.clock.serverTimeMs,
        });
      } catch {
        /* round gone */
      }
    }, 1000);
    // Don't keep the process alive solely for idle rounds under tests.
    if (typeof timer === "object" && "unref" in timer) {
      timer.unref();
    }
    this.clockTimers.set(roundId, timer);
  }

  private stopClockTimer(roundId: string): void {
    const t = this.clockTimers.get(roundId);
    if (t) {
      clearInterval(t);
      this.clockTimers.delete(roundId);
    }
  }

  /** Test helper / graceful shutdown. */
  stopAllTimers(): void {
    for (const roundId of [...this.clockTimers.keys()]) {
      this.stopClockTimer(roundId);
    }
  }

  /**
   * Drop every subscriber and leave timers/history for `app.close()` path.
   * Force-close sockets so Node's event loop can exit under `tsx watch` restarts
   * (open WS clients otherwise keep the process alive past SIGTERM).
   */
  disconnectAll(code = 1001, reason = "server shutting down"): void {
    for (const c of [...this.clients]) {
      try {
        c.socket.close(code, reason);
      } catch {
        try {
          c.socket.terminate();
        } catch {
          /* already dead */
        }
      }
    }
    this.clients.clear();
    this.stopAllTimers();
  }
}

export const liveHub = new LiveHub();
