# Backend — services/api (`@crossfire/api`)

Fastify 5 REST + WebSocket. Entry `src/index.ts` (`main()`), config `src/config.ts` (env-driven). Bind :8080.

## Source map
- `debate/engine.ts` — `DebateEngine` (singleton `debateEngine`): SOURCE OF TRUTH for phase order, speech clocks, prep deduction, pause rules. Round lifecycle + in-memory store + TTL/LRU eviction (`EvictReason`, `RoundMeta`, `DebateEngineOptions`). Throws `IllegalActionError` / `RoundNotFoundError`.
- `ws/hub.ts` — `LiveHub` (singleton `liveHub`): per-round pub/sub, broadcast sequencing, reconnect history. `Client`, `RoomEventRecord`, `HISTORY_TYPES`, `ROOM_HISTORY_LIMIT`.
- `ws/` route `routes/live.ts` — WS endpoint `/v1/rounds/:id/live`.
- `routes/rounds.ts` — REST rounds CRUD + `POST /v1/rounds/:id/actions`.
- `speech/session.ts` — per-speech STT session; `speech/roundSpeech.ts` wires round↔speech.
- `speech/stt/` — `types.ts` (`SttProvider` interface), `mock.ts`, `elevenlabs.ts`, `index.ts` (env selection).

## WS sequencing invariants (subtle — see README §4/§5)
- **`eventSeq` is a ROOM sequence**, not per-socket. All subscribers share one contiguous broadcast seq.
- Private replies (`audio.ack`, `pong`, join snapshot, hello) **stamp** current seq WITHOUT advancing it.
- **`clock.tick`** (1 Hz per room) advances seq for live consumers but is NOT stored in reconnect history (else ticks flush transcript finals). Excluded from `HISTORY_TYPES`.
- Resume = `hello.lastEventSeq` + history replay + connection-local snapshot.

## Speech path (README §6)
- Audio accepted only when round is **live** with an active phase.
- **First writer owns the mic** per round → second streaming tab gets `MIC_TAKEN`.
- STT is **lazy** — no ElevenLabs socket for projector/read-only tabs.
- Mock STT only emits debate text after audio energy (silence stays quiet).

## Round lifecycle
- In-memory only. Idle/completed TTL + max-count LRU evict UNPROTECTED rounds; open live sockets PROTECT a round; eviction drops that round's hub seq/history. Tunables: `ROUND_*` env.

Cross-refs: WS/REST message shapes in `mem:contracts/core`.
