import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import type { ServerMessage } from "@crossfire/contracts";
import { LiveHub } from "./hub.js";

/** Minimal WS stub that records outbound JSON messages. */
function mockSocket() {
  const sent: ServerMessage[] = [];
  const socket = {
    readyState: 1, // OPEN
    OPEN: 1,
    send(raw: string) {
      sent.push(JSON.parse(raw) as ServerMessage);
    },
  };
  return { socket: socket as unknown as import("ws").WebSocket, sent };
}

describe("LiveHub sequencing", () => {
  let hub: LiveHub;

  beforeEach(() => {
    hub = new LiveHub();
  });

  afterEach(() => {
    hub.stopAllTimers();
  });

  it("room events advance a single shared eventSeq", () => {
    const a = mockSocket();
    const b = mockSocket();
    hub.subscribe("r1", a.socket);
    hub.subscribe("r1", b.socket);

    hub.broadcastRoom("r1", {
      type: "transcript.partial",
      eventSeq: 0,
      text: "hello",
      t: 1,
    });
    hub.broadcastRoom("r1", {
      type: "transcript.final",
      eventSeq: 0,
      utterance: {
        id: "u1",
        phaseId: null,
        text: "hello world",
        t0Ms: 0,
        t1Ms: 100,
        isFinal: true,
      },
    });

    assert.equal(hub.currentRoomSeq("r1"), 2);
    assert.equal(a.sent.length, 2);
    assert.equal(b.sent.length, 2);
    assert.equal(a.sent[0]?.eventSeq, 1);
    assert.equal(a.sent[1]?.eventSeq, 2);
    assert.deepEqual(
      a.sent.map((m) => m.eventSeq),
      b.sent.map((m) => m.eventSeq),
    );
  });

  it("sendLocal does not consume room sequence numbers", () => {
    const a = mockSocket();
    const b = mockSocket();
    hub.subscribe("r1", a.socket);
    hub.subscribe("r1", b.socket);

    hub.broadcastRoom("r1", {
      type: "clock.tick",
      eventSeq: 0,
      speechMsRemaining: 1000,
      running: true,
      serverTimeMs: 1,
    });
    assert.equal(hub.currentRoomSeq("r1"), 1);

    // Tab A streams audio acks — must not create holes for tab B.
    for (let i = 0; i < 5; i++) {
      hub.sendLocal(a.socket, "r1", {
        type: "audio.ack",
        lastSeq: i,
        chunks: i,
        bytes: i * 100,
        rms: 0.1,
        speaking: true,
      });
    }

    assert.equal(hub.currentRoomSeq("r1"), 1);
    assert.equal(a.sent.filter((m) => m.type === "audio.ack").length, 5);
    for (const ack of a.sent.filter((m) => m.type === "audio.ack")) {
      assert.equal(ack.eventSeq, 1, "acks stamp latest room seq");
    }

    hub.broadcastRoom("r1", {
      type: "clock.tick",
      eventSeq: 0,
      speechMsRemaining: 900,
      running: true,
      serverTimeMs: 2,
    });
    assert.equal(hub.currentRoomSeq("r1"), 2);

    // Tab B's room stream is contiguous: 1, 2 — no gaps from A's acks.
    const bTicks = b.sent.filter((m) => m.type === "clock.tick");
    assert.deepEqual(
      bTicks.map((m) => m.eventSeq),
      [1, 2],
    );
  });

  it("one clock timer fans out the same tick to all sockets", async () => {
    const a = mockSocket();
    const b = mockSocket();
    let ticks = 0;
    hub.setClockTickProvider(() => {
      ticks += 1;
      return {
        id: "r1",
        format: "ld",
        mode: "coach",
        resolution: "R",
        status: "live",
        teams: {
          aff: { side: "aff", label: "Aff" },
          neg: { side: "neg", label: "Neg" },
        },
        phaseIndex: 0,
        phaseId: "1ac",
        prep: { affMs: 0, negMs: 0 },
        clock: {
          speechMsRemaining: 360_000 - ticks,
          serverTimeMs: Date.now(),
          running: true,
        },
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
    });

    hub.subscribe("r1", a.socket);
    hub.subscribe("r1", b.socket);

    await new Promise((r) => setTimeout(r, 1100));

    const aTicks = a.sent.filter((m) => m.type === "clock.tick");
    const bTicks = b.sent.filter((m) => m.type === "clock.tick");
    assert.ok(aTicks.length >= 1, "expected at least one shared tick");
    assert.equal(aTicks.length, bTicks.length);
    assert.deepEqual(
      aTicks.map((m) => m.eventSeq),
      bTicks.map((m) => m.eventSeq),
    );
    // Provider called once per tick, not once per socket.
    assert.equal(ticks, aTicks.length);
  });

  it("replaySince delivers room events after a cursor", () => {
    const a = mockSocket();
    const rejoin = mockSocket();
    hub.subscribe("r1", a.socket);

    hub.broadcastRoom("r1", {
      type: "transcript.partial",
      eventSeq: 0,
      text: "one",
      t: 1,
    });
    hub.broadcastRoom("r1", {
      type: "transcript.partial",
      eventSeq: 0,
      text: "two",
      t: 2,
    });
    hub.broadcastRoom("r1", {
      type: "transcript.partial",
      eventSeq: 0,
      text: "three",
      t: 3,
    });

    const n = hub.replaySince("r1", 1, rejoin.socket);
    assert.equal(n, 2);
    assert.deepEqual(
      rejoin.sent.map((m) => m.eventSeq),
      [2, 3],
    );
  });

  it("does not buffer clock.tick in reconnect history", () => {
    const a = mockSocket();
    hub.subscribe("r1", a.socket);

    hub.broadcastRoom("r1", {
      type: "clock.tick",
      eventSeq: 0,
      speechMsRemaining: 1000,
      running: true,
      serverTimeMs: 1,
    });
    hub.broadcastRoom("r1", {
      type: "transcript.final",
      eventSeq: 0,
      utterance: {
        id: "u1",
        phaseId: "1ac",
        text: "keep me",
        t0Ms: 0,
        t1Ms: 1,
        isFinal: true,
      },
    });
    hub.broadcastRoom("r1", {
      type: "clock.tick",
      eventSeq: 0,
      speechMsRemaining: 900,
      running: true,
      serverTimeMs: 2,
    });

    assert.equal(hub.currentRoomSeq("r1"), 3);
    assert.equal(hub.historySize("r1"), 1, "only transcript/finals (etc) in history");

    const rejoin = mockSocket();
    const n = hub.replaySince("r1", 0, rejoin.socket);
    assert.equal(n, 1);
    assert.equal(rejoin.sent[0]?.type, "transcript.final");
    assert.equal(rejoin.sent[0]?.eventSeq, 2);
  });
});
