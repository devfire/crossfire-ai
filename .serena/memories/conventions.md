# Conventions

- **ES modules only** (`"type": "module"`). Use `.js`-less relative imports resolved by TS/tsx; cross-package imports go through `@crossfire/contracts`.
- **Contracts are the single FE↔BE boundary.** New shared type / WS event / format → add to `packages/contracts/src`, export via `index.ts`, rebuild contracts. Do NOT duplicate types in web or api.
- **Validation with zod** at API boundaries (REST bodies, inbound WS messages). Event/message unions live in `contracts/src/events.ts`.
- **Tests:** Node built-in test runner (`node:test`), colocated `*.test.ts` next to source. No Jest/Vitest.
- **Errors are typed classes** in the engine (`IllegalActionError`, `RoundNotFoundError`) — illegal debate transitions throw rather than silently no-op.
- **Adapter pattern for vendors:** implement the `SttProvider` interface (`speech/stt/types.ts`); engine/session never import a concrete vendor. Selection is env-driven (`STT_PROVIDER`).
- **Env discipline:** browser-visible config MUST be `VITE_*` (compiled in at build). Secrets and server config MUST NOT be `VITE_*`. See `mem:core` invariants.
- **Serena is in planning mode by default** for this project (read-only analysis) — switch modes before editing if a task requires writes.
