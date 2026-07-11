# Suggested Commands

Run from repo root unless noted. Two terminals for local dev (API + web).

## Dev
- `npm install` — installs all workspaces; `postinstall` builds `@crossfire/contracts` first.
- `npm run dev:api` — Fastify API on :8080 (`tsx watch`, loads root `.env`).
- `npm run dev:web` — Vite SPA on :5173.

## Build (order matters: contracts → api → web)
- `npm run build` — full build in correct order.
- `npm run build:api` / `npm run build:web` — each rebuilds contracts first.

## Verify
- `npm run typecheck` — all workspaces (`--if-present`).
- `npm test` — all workspaces. API/contracts use Node built-in test runner (`node --import tsx --test`), tests are `src/**/*.test.ts` colocated. Web has no tests yet.

## URLs
- Web http://localhost:5173 · API health http://localhost:8080/health · Live WS `ws://localhost:8080/v1/rounds/:id/live`

## Env
- Copy `.env.example` → `.env` (defaults fine for mock STT). Root `.env` is loaded by the API dev process.

## Notes
- No lint/format tooling configured (no ESLint/Prettier). Do not invent lint commands.
- Linux system; standard GNU coreutils. Test script uses `find src -name '*.test.ts'`.
