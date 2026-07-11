# Crossfire AI — Core

AI debate assistant for HS Public Forum / Lincoln–Douglas / Policy. Live mic capture → low-latency STT → format-aware clocks/prep; streaming LLM coach + TTS planned, not wired.

**Status:** localhost MVP. Rounds are in-memory (no DB). STT = `mock` by default, `elevenlabs` when configured. LLM coach + TTS not implemented.

## Monorepo layout (npm workspaces)
- `apps/web` — Vite + React SPA (setup + live round UI). See `mem:frontend/core`.
- `services/api` — Fastify REST + WebSocket debate engine + speech gateway. See `mem:backend/core`.
- `packages/contracts` — `@crossfire/contracts`, shared types/formats/event schemas; the ONLY FE↔BE contract. See `mem:contracts/core`.
- `docs/` — architecture.md, amplify-hosting.md, stt-elevenlabs.md.
- `improvements.md` — hardening backlog / review tracker.

## Project-wide invariants
- **FE and BE fully decoupled.** SPA never imports server modules or secrets; all shared knowledge flows through `@crossfire/contracts`.
- **All API keys stay server-side.** Never expose STT/LLM keys to the browser. FE env is `VITE_*` only (baked in at Vite build time); backend env must never be `VITE_*`.
- **`DebateEngine` is source of truth** for phase order, clocks, prep, pause rules. Clients display state, don't compute next phase. Illegal transitions throw server-side.
- **Vendor adapters behind one interface** (`SttProvider`); engine never imports ElevenLabs. Future coach/TTS follow same pattern.
- No durable audio store; PCM → transcripts, room state dropped on TTL/restart.

## Where things live
- Build/run/test commands: `mem:suggested_commands`
- Stack + version pins: `mem:tech_stack`
- Code style / naming / patterns: `mem:conventions`
- Done-definition (typecheck/test): `mem:task_completion`
