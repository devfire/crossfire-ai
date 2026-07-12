# Architecture

## Decoupling

| Component | Location | Deploy |
|-----------|----------|--------|
| Vite SPA | `apps/web` | **AWS Amplify Hosting** |
| API + WebSocket | `services/api` | Container (App Runner / ECS) |
| Shared contracts | `packages/contracts` | Workspace package only |

Frontend depends **only** on `@crossfire/contracts` for types/events.  
No STT/LLM keys, prompts, or debate authority in the browser.

```
Browser (Amplify CDN)
  ├─ static UI
  └─ REST + WSS ──► api.example.com (container)
                       ├ debate-engine (source of truth)
                       ├ speech-gateway (future)
                       └ coach (future)
```

## Live protocol

WebSocket: `GET /v1/rounds/:id/live` (`@fastify/websocket`)

- Client: `hello`, `intent`, `audio.chunk`, `ping`
- Server: `round.snapshot`, `clock.tick`, `transcript.*`, `coach.*`, `rule.flag`

See `packages/contracts/src/events.ts`.

## Locality vs production

| | Local | Prod |
|--|-------|------|
| Web | `localhost:5173` | Amplify |
| API | `localhost:8080` | App Runner / Fargate |
| Config | root `.env` (`VITE_*`) | Amplify env + API Secrets Manager |

## SPA routing on Amplify

Client routes like `/rounds/:id` need a **200 rewrite** to `/index.html` for non-asset paths (Amplify Hosting rewrites). Configure in Amplify Console → Rewrites and redirects if not applied by `amplify.yml` UI settings.

Example rule:

```json
{
  "source": "/<*>",
  "target": "/index.html",
  "status": "200",
  "condition": "!(/<*>.css|/<*>.js|/<*>.png|/<*>.jpg|/<*>.svg|/<*>.ico|/<*>.woff2)"
}
```

## Speech pipeline

Mic (SPA) → `audio.chunk` → `SpeechSession` → lazy `SttProvider` (`mock` | `elevenlabs` | `nova-sonic`) → `transcript.*`.

Guards:
- Audio only while round is **live** with an active phase (`allowAudio`)
- **One mic owner** per round (first socket to stream wins; `MIC_TAKEN` otherwise)
- Client VAD gates chunks (no silence upload) and debounces `speech_end`
- Mock STT only invents text when RMS has energy
- Vendor streams open on first audio/mark (projector tabs cost nothing); ElevenLabs reconnects with backoff

See [`stt-elevenlabs.md`](./stt-elevenlabs.md) and [`stt-nova-sonic.md`](./stt-nova-sonic.md).

## Live controls (single write path)

The Live UI sends all mutations as WebSocket `intent` messages so STT commit + `round.snapshot` stay atomic. REST `POST /v1/rounds/:id/actions` remains for tools/tests and now also calls `commitRoundSpeech` on `end_speech` / `complete_round`.

## In-memory round lifecycle

MVP state is process-local (`DebateEngine` + `LiveHub`). Abandoned setup reloads and finished rounds would otherwise accumulate for the life of `npm run dev:api`.

| Policy | Default | Env |
|--------|---------|-----|
| Idle TTL (setup/live/paused) | 2h since last get/apply | `ROUND_IDLE_TTL_MS` |
| Completed TTL | 30m since last touch | `ROUND_COMPLETED_TTL_MS` |
| Max rounds | 100 (LRU, prefers completed/setup) | `ROUND_MAX_COUNT` |
| Sweep interval | 60s | `ROUND_SWEEP_INTERVAL_MS` |

Rounds with open live sockets are **protected** and never reaped. Eviction also calls `LiveHub.forgetRound` so `roomSeq` / history maps do not leak independently.

## Live `eventSeq` model

`eventSeq` is a **per-round room sequence**, not per-socket:

| Kind | Examples | Advances room seq? | Delivery |
|------|----------|--------------------|----------|
| Room | shared `clock.tick`, mutation `round.snapshot`, `transcript.*`, coach/claim | yes | broadcast to all subscribers |
| Connection-local | join `round.snapshot`, `audio.ack`, `pong`, transport `error`, `hello.ok` | **no** (stamps latest room seq) | single socket |

Clock ticks are **hub-owned** (one interval per round). Private per-socket heartbeats previously burned shared seq numbers and produced multi-tab gaps — fixed.

On reconnect, client `hello.lastEventSeq` triggers room-history replay (`LiveHub.replaySince`) plus a connection-local authoritative `round.snapshot` (converge without inventing holes for other tabs).

**Replay history** stores mutation snapshots, transcripts, claims, coach, and rule flags only — **not** `clock.tick` (1Hz ticks would evict useful finals within ~4 minutes). Clients converge the clock from the next live tick or snapshot. `hello.protocolVersion` must match `WS_PROTOCOL_VERSION`.

## Next modules

1. Claim extract + coach stream (LLM)  
2. ElevenLabs TTS for spar mode  
3. Persist rounds (Postgres) when leaving in-memory MVP  
4. Optional Deepgram STT adapter for bake-off  
