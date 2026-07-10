import type { ClientMessage, ServerMessage } from "@crossfire/contracts";
import { WS_PROTOCOL_VERSION } from "@crossfire/contracts";
import { liveRoundUrl } from "../config";

export type LiveHandlers = {
  onMessage: (msg: ServerMessage) => void;
  onStatus: (status: "connecting" | "live" | "reconnecting" | "closed") => void;
  onError?: (err: Event) => void;
};

/**
 * Thin WS client — no debate rules. Only reduces server events.
 */
/** Room event types that advance shared resume cursors. */
const ROOM_EVENT_TYPES = new Set<ServerMessage["type"]>([
  "round.snapshot",
  "transcript.partial",
  "transcript.final",
  "claim.upsert",
  "rule.flag",
  "coach.delta",
  "coach.done",
  "clock.tick",
]);

export class LiveRoundSocket {
  private ws: WebSocket | null = null;
  private intentionalClose = false;
  private reconnectTimer: number | null = null;
  /** Highest room eventSeq observed (for hello.lastEventSeq resume). */
  private lastRoomEventSeq = 0;

  constructor(
    private readonly roundId: string,
    private readonly handlers: LiveHandlers,
  ) {}

  get isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  get lastEventSeq(): number {
    return this.lastRoomEventSeq;
  }

  connect(): void {
    this.intentionalClose = false;
    this.handlers.onStatus("connecting");
    const ws = new WebSocket(liveRoundUrl(this.roundId));
    this.ws = ws;

    ws.onopen = () => {
      this.handlers.onStatus("live");
      const hello: ClientMessage = {
        type: "hello",
        protocolVersion: WS_PROTOCOL_VERSION,
      };
      if (this.lastRoomEventSeq > 0) {
        hello.lastEventSeq = this.lastRoomEventSeq;
      }
      this.send(hello);
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as ServerMessage;
        if (
          ROOM_EVENT_TYPES.has(msg.type) &&
          typeof msg.eventSeq === "number" &&
          msg.eventSeq > this.lastRoomEventSeq
        ) {
          this.lastRoomEventSeq = msg.eventSeq;
        }
        this.handlers.onMessage(msg);
      } catch {
        /* ignore malformed */
      }
    };

    ws.onerror = (ev) => {
      this.handlers.onError?.(ev);
    };

    ws.onclose = () => {
      this.ws = null;
      if (this.intentionalClose) {
        this.handlers.onStatus("closed");
        return;
      }
      this.handlers.onStatus("reconnecting");
      this.reconnectTimer = window.setTimeout(() => this.connect(), 1000);
    };
  }

  send(msg: ClientMessage): boolean {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
      return true;
    }
    return false;
  }

  close(): void {
    this.intentionalClose = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.ws?.close();
    this.ws = null;
    this.handlers.onStatus("closed");
  }
}
