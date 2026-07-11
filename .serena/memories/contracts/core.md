# Contracts — packages/contracts (`@crossfire/contracts`)

The ONLY FE↔BE contract. All shared types/formats/event schemas here; both web and api import from it (workspace dep `*` → built `dist/`). Built first (`postinstall` + build order). Add new shared type → export via `src/index.ts` → rebuild.

## Source map
- `round.ts` — `RoundState`, `ClockState`, `PrepState`, `RoundStatus`, `RoundActionName`, create/action request+response types, `Utterance`, `TeamInfo`, `Claim`/`RuleFlag`/`RuleSeverity` (coach primitives, forward-looking).
- `formats.ts` — debate format definitions: `PUBLIC_FORUM`, `LINCOLN_DOUGLAS`, `POLICY` (+ `FORMATS` map, `getFormat`), `PhaseDefinition`/`PhaseKind`, `DebateFormatId`, `DebateMode`, `Side`. Engine phase order derives from these.
- `events.ts` — WS protocol: `ClientMessage`/`ServerMessage` unions, `ClientEventType`/`ServerEventType`, `WS_PROTOCOL_VERSION`. Governs the hub↔socket wire format.
- `audio.ts` — audio/PCM chunk contract types.
- `index.ts` — barrel export (public surface).

## Notes
- `formats.test.ts` colocated (Node test runner).
- Changing an event shape or format is a breaking FE↔BE change — bump/verify `WS_PROTOCOL_VERSION` and both consumers. See `mem:backend/core` (hub sequencing) and `mem:frontend/core` (`LiveRoundSocket`).
