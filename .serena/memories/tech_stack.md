# Tech Stack

- **Language:** TypeScript 5.8, ES modules (`"type": "module"` everywhere). Node ≥ 20 (engines pin).
- **Package manager:** npm workspaces (`apps/*`, `packages/*`, `services/*`). Root `package.json` is private, orchestrates per-workspace scripts.

## apps/web (`@crossfire/web`)
- React 19 + react-dom 19, react-router-dom 7.
- Vite 6 (`@vitejs/plugin-react`). Dev server :5173.
- Audio: browser AudioWorklet PCM capture (no extra deps).

## services/api (`@crossfire/api`)
- Fastify 5 + `@fastify/cors` 11 + `@fastify/websocket` 11.
- zod 3 for request/message validation.
- Dev via `tsx watch`; build via `tsc`; run via `node dist/`. Bind :8080.

## packages/contracts (`@crossfire/contracts`)
- Zero runtime deps beyond TS; built with `tsc` to `dist/`. Consumed as `*` workspace dep. Built first (root `postinstall` + build order).

## Version-pin notes
- React 19 / Vite 6 / Fastify 5 are all current-major — check compat before downgrading.
- ElevenLabs STT model default `scribe_v2_realtime` (see `.env.example`).
