import type { ClientMessage, ServerMessage } from "@crossfire/contracts";
import { WS_PROTOCOL_VERSION } from "@crossfire/contracts";
import { liveRoundUrl } from "../config";

export type LiveConnStatus =
  | "connecting"
  | "live"
  | "reconnecting"
  | "offline"
  | "closed";

export type LiveHandlers = {
  onMessage: (msg: ServerMessage) => void;
  onStatus: (status: LiveConnStatus) => void;
  onError?: (err: Event) => void;
};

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

/** First reconnect delay after unexpected close. */
const RECONNECT_BASE_MS = 1_000;
/** Cap so local restarts aren't silent for minutes. */
const RECONNECT_MAX_DELAY_MS = 15_000;
/**
 * Stop after this many consecutive failed closes.
 * With exp backoff + jitter this spans roughly ~2–3 minutes of API downtime
 * without spamming forever while iterating on `npm run dev:api`.
 */
const RECONNECT_MAX_ATTEMPTS = 12;

function reconnectDelayMs(attempt: number): number {
  // attempt is 1-based when scheduling the first reconnect after a drop.
  const exp = Math.min(
    RECONNECT_MAX_DELAY_MS,
    RECONNECT_BASE_MS * 2 ** Math.max(0, attempt - 1),
  );
  // ±20% jitter so multi-tab restarts don't thundering-herd.
  const jitter = exp * (0.8 + Math.random() * 0.4);
  return Math.round(jitter);
}

/**
 * Thin WS client — no debate rules. Only reduces server events.
 * Reconnects with exponential backoff + attempt cap; call reconnect() after offline.
 */
export class LiveRoundSocket {
  private ws: WebSocket | null = null;
  private intentionalClose = false;
  private reconnectTimer: number | null = null;
  /** Failures since last successful open (reset on open). */
  private attempt = 0;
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

  get reconnectAttempt(): number {
    return this.attempt;
  }

  connect(): void {
    this.intentionalClose = false;
    this.clearReconnectTimer();
    this.openSocket(this.attempt > 0 ? "reconnecting" : "connecting");
  }

  /** Manual retry after the auto-reconnect cap is hit. */
  reconnect(): void {
    this.intentionalClose = false;
    this.attempt = 0;
    this.clearReconnectTimer();
    this.openSocket("connecting");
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
    this.clearReconnectTimer();
    this.attempt = 0;
    const ws = this.ws;
    this.ws = null;
    if (ws) this.abandonSocket(ws);
    this.handlers.onStatus("closed");
  }

  /** Detach handlers; only call close() once the socket has left CONNECTING. */
  private abandonSocket(ws: WebSocket): void {
    ws.onopen = null;
    ws.onmessage = null;
    ws.onerror = null;
    ws.onclose = null;
    // CONNECTING + close() → Chrome console error (harmless but scary).
    // Wait for open/error then close, or close if already open/closing.
    if (ws.readyState === WebSocket.CONNECTING) {
      const finish = () => {
        try {
          ws.close();
        } catch {
          /* ignore */
        }
      };
      ws.addEventListener("open", finish, { once: true });
      ws.addEventListener("error", finish, { once: true });
      return;
    }
    if (
      ws.readyState === WebSocket.OPEN ||
      ws.readyState === WebSocket.CLOSING
    ) {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }
  }

  private openSocket(status: LiveConnStatus): void {
    // Drop any prior socket without treating its close as a new failure.
    // Prefer abandon over close() while CONNECTING — browsers log a noisy
    // console error for "WebSocket is closed before the connection is
    // established" on React StrictMode remount and reconnect races.
    if (this.ws) {
      this.abandonSocket(this.ws);
    }

    this.handlers.onStatus(status);
    const ws = new WebSocket(liveRoundUrl(this.roundId));
    this.ws = ws;

    ws.onopen = () => {
      this.attempt = 0;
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
      // Ignore events from a superseded socket instance.
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.intentionalClose) {
        this.handlers.onStatus("closed");
        return;
      }
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    this.attempt += 1;
    if (this.attempt > RECONNECT_MAX_ATTEMPTS) {
      this.handlers.onStatus("offline");
      return;
    }
    const delay = reconnectDelayMs(this.attempt);
    this.handlers.onStatus("reconnecting");
    this.clearReconnectTimer();
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      if (this.intentionalClose) return;
      this.openSocket("reconnecting");
    }, delay);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}

/** Exported for tests / docs. */
export const __reconnectTuning = {
  RECONNECT_BASE_MS,
  RECONNECT_MAX_DELAY_MS,
  RECONNECT_MAX_ATTEMPTS,
  reconnectDelayMs,
} as const;
