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

Mic (SPA) → `audio.chunk` → `SpeechSession` → `SttProvider` (`mock` | `elevenlabs`) → `transcript.*`.

See [`stt-elevenlabs.md`](./stt-elevenlabs.md).

## Next modules

1. Claim extract + coach stream (LLM)  
2. ElevenLabs TTS for spar mode  
3. Persist rounds (Postgres) when leaving in-memory MVP  
4. Optional Deepgram STT adapter for bake-off  
