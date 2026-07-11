# Crossfire AI

High-school debate assistant for Public Forum, Lincoln–Douglas, and Policy. Live mic capture, low-latency speech-to-text, format-aware clocks and prep, and (next) streaming coach feedback — without putting AI keys or debate authority in the browser.

**Status:** localhost MVP. Rounds are in-memory; STT is mock by default, or ElevenLabs Scribe / Amazon Nova 2 Sonic when configured. LLM coach and TTS are not wired yet.

---

## What’s in the monorepo

| Path | Role |
|------|------|
| `apps/web` | Vite + React SPA (setup + live round UI) |
| `services/api` | Fastify REST + WebSocket debate engine, speech gateway |
| `packages/contracts` | Shared types, formats, event schemas — **the only FE↔BE contract** |
| `docs/` | Architecture, Amplify hosting, STT notes |
| `improvements.md` | Hardening backlog / review tracker |

Deploy shape (when ready):

```
Browser ──Amplify Hosting── apps/web static
   │
   └── REST + WSS ── container ── services/api
                                   (+ secrets, no browser keys)
```

---

## Run locally

**Requirements:** Node ≥ 20, two terminals.

```bash
cp .env.example .env   # optional; defaults are fine for mock STT
npm install

# terminal 1 — API (loads root .env)
npm run dev:api

# terminal 2 — SPA
npm run dev:web
```

| Service | URL |
|---------|-----|
| Web | http://localhost:5173 |
| API health | http://localhost:8080/health |
| Live WS | `ws://localhost:8080/v1/rounds/:id/live` |

**Smoke path**

1. Setup → create a PF/LD/Policy round → open live URL.  
2. **Start round** (WebSocket control).  
3. **Enable mic** (only works while status is live with a phase).  
4. Speak (or leave mock STT with energy) → partials/finals in the transcript pane.  
5. End speech / pause / prep / complete via the control bar.

**Tests & build**

```bash
npm test                 # all workspaces
npm run build            # contracts → api → web
npm run typecheck
```

### Env that matters

Frontend (`VITE_*` only — baked in at Vite build time):

```bash
VITE_API_BASE_URL=http://localhost:8080
VITE_WS_BASE_URL=ws://localhost:8080
```

Backend (server only — **never** `VITE_*`):

| Variable | Default | Meaning |
|----------|---------|---------|
| `PORT` / `HOST` | `8080` / `0.0.0.0` | Bind |
| `CORS_ORIGINS` | localhost:5173 | Comma-separated |
| `STT_PROVIDER` | `mock` | `mock` \| `elevenlabs` \| `nova-sonic` |
| `ELEVENLABS_API_KEY` | — | Required for real STT |
| `NOVA_SONIC_REGION` | `us-east-1` | AWS Region for Nova 2 Sonic |
| `NOVA_SONIC_MODEL` | `amazon.nova-2-sonic-v1:0` | Amazon Bedrock model ID |
| `ROUND_*` | see `.env.example` | Idle TTL / max rounds / sweep |

Details: [`docs/stt-elevenlabs.md`](docs/stt-elevenlabs.md), [`docs/stt-nova-sonic.md`](docs/stt-nova-sonic.md), [`docs/architecture.md`](docs/architecture.md).

---

## Non-obvious design choices

These are easy to miss if you only skim the UI.

### 1. Fully decoupled FE / BE, contracts only

The SPA never imports server modules or secrets. Shared knowledge is **`@crossfire/contracts`** (formats, `RoundState`, WS event types). Amplify hosts static UI; debate timers, phases, STT, and future coach stay on the API process.

### 2. Debate engine is source of truth

`DebateEngine` owns phase order, speech clocks, prep deduction, and pause rules. Clients display state; they don’t compute “what speech is next.” Illegal transitions (e.g. `end_speech` while **paused**) throw server-side so a coach can’t accidentally skip a phase by ending speech mid-pause.

### 3. Live controls prefer WebSocket `intent`

The Live page sends start/end/pause/prep/complete as **WS `intent`**, not REST. That keeps STT commit + `round.snapshot` on one path. REST `POST /v1/rounds/:id/actions` remains for scripts/tests and still flushes open speech sessions on end/complete.

### 4. `eventSeq` is a *room* sequence, not per socket

All subscribers on a round see one contiguous broadcast sequence. Private replies (`audio.ack`, `pong`, join snapshot, hello) **stamp** the current seq without advancing it — so multi-tab heartbeats don’t open holes for other clients. Resume uses `hello.lastEventSeq` + history replay + a connection-local snapshot.

### 5. Clock ticks are hub-owned and not replay history

One 1 Hz timer per room fans out `clock.tick`. Those ticks **advance** room seq for live consumers but are **not stored** in the reconnect buffer (otherwise ~4 minutes of ticks would flush transcript finals). After reconnect, the timer resumes; UI also interpolates between samples so the clock doesn’t only jump once per second.

### 6. Speech path is gated and quiet when idle

- Audio accepted only when the round is **live** with an active phase.  
- Client VAD: PCM uploaded while speaking; debounced `speech_end` (~1 s silence).  
- **First writer owns the mic** for the round (`MIC_TAKEN` for a second baseURL tab that streams).  
- STT is **lazy** (no vendor stream for pure projector tabs).  
- Mock STT only invents debate text after energy — silence does not pollute demos.

### 7. In-memory rounds don’t live forever

Long `npm run dev:api` sessions used to accumulate abandoned setup rounds and hub maps forever. Idle/completed TTLs + max-count LRU evict unprotected rooms; open live sockets **protect** a round. Eviction also drops hub seq/history for that id. See `ROUND_*` in `.env.example`.

### 8. Vendor adapters stay behind one interface

`SttProvider` (`mock` | `elevenlabs` | `nova-sonic`) is swappable; the engine never imports vendor SDKs. Future coach/TTS should follow the same pattern. Keys and AWS credentials stay on the API.

### 9. No long-term raw audio by default

MVP turns PCM into transcripts (and drops room state on TTL/restart). School/privacy-minded: no recording consent UI yet, and no durable audio store — against accidental permanent retention.

---

## Scripts

| Command | Purpose |
|---------|---------|
| `npm run dev:web` | Vite SPA (:5173) |
| `npm run dev:api` | Fastify API (:8080) |
| `npm run build` | contracts → api → web |
| `npm run build:web` | SPA only (`apps/web/dist`) |
| `npm test` | unit tests (contracts + api) |
| `npm run typecheck` | workspaces |

---

## Production sketch

- **Web:** Amplify Hosting builds `apps/web` via `amplify.yml`. Set `VITE_API_BASE_URL` / `VITE_WS_BASE_URL` to the API origin. SPA deep links need the 200 rewrite to `index.html` — see [`docs/amplify-hosting.md`](docs/amplify-hosting.md).  
- **API:** Docker image under `services/api`; CORS to the Amplify origin; secrets for STT/LLM in the runtime env, not the static build.

---

## Roadmap (near)

1. Streaming LLM coach (`coach.delta` / claims / rule flags) on transcript finals  
2. ElevenLabs TTS spar mode  
3. Optional Deepgram STT bake-off  
4. Persist rounds (Postgres) when leaving the in-memory MVP  
5. Multi-mic speaker tags / auth for classroom tenancy  

Issues worth knowing about while demoing: [`improvements.md`](improvements.md).
