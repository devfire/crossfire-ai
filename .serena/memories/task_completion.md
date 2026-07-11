# Task Completion

Run before considering a coding task done (from repo root):

1. `npm run typecheck` — all workspaces must pass (`tsc --noEmit`).
2. `npm test` — contracts + api Node test suites must pass.
3. If contracts changed: `npm run build` (or at least rebuild contracts) so api/web pick up new types — the `*` workspace dep resolves to `dist/`.

No linter/formatter is configured — there is nothing to run for lint/format. Do not fabricate one.

For behavior changes, smoke-test the live path manually (see README "Smoke path"): create round → start → enable mic → speak → transcript finals → end/pause/prep/complete.
