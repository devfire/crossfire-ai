# Frontend — apps/web (`@crossfire/web`)

Vite 6 + React 19 SPA. Entry `src/main.tsx`, routing `src/App.tsx` (react-router-dom 7). Config `src/config.ts` reads `VITE_*` only.

## Source map
- `pages/SetupPage.tsx` — create round (pick format/mode), then open live URL.
- `pages/LivePage.tsx` — live round UI: control bar, transcript, clock. Helpers `useInterpolatedMs` (smooths 1 Hz `clock.tick` between samples), `LevelMeter`.
- `api/client.ts` — REST client to API base.
- `api/live.ts` — `LiveRoundSocket`: WS client with reconnect (`reconnectDelayMs` backoff, `RECONNECT_*` tuning), `LiveConnStatus`, `LiveHandlers`, `ROOM_EVENT_TYPES`. Resume via `hello.lastEventSeq`.
- `hooks/useMicStream.ts` — React hook wrapping mic capture + upload.
- `audio/MicCapture.ts` — `MicCapture` class (AudioWorklet PCM, client VAD, `MicStatus`, `PROCESS_FRAME_SAMPLES`). `pcm.ts` PCM helpers. `pcmCaptureWorkletSource.ts` holds the worklet as an inlined string (`pcmCaptureWorkletUrl` builds a blob URL — avoids separate worklet file/bundling).
- `lib/time.ts` — clock formatting.

## Behavior notes (README §3/§6)
- Live controls send start/end/pause/prep/complete as **WS `intent`**, not REST — keeps STT commit + `round.snapshot` on one path.
- Mic auto-starts on live connect (recent change); only streams while round is live with a phase.
- Client VAD: uploads PCM while speaking, debounced `speech_end` (~1 s silence).

## Constraints
- Never import server code or use non-`VITE_*` env. All BE knowledge via `@crossfire/contracts` (`mem:contracts/core`).
- SPA deep links need Amplify 200-rewrite to `index.html` (`public/_redirects`, `docs/amplify-hosting.md`).
- No test setup in web workspace yet.
