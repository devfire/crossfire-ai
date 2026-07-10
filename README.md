# Crossfire AI

High-school debate assistant with live mic capture, low-latency speech, and format-aware coaching.

## Architecture

Fully decoupled frontend and backend:

| Piece | Path | Deploy |
|-------|------|--------|
| Vite SPA | `apps/web` | **AWS Amplify Hosting** |
| API + WebSocket | `services/api` | Container (App Runner / ECS) |
| Shared contracts | `packages/contracts` | Published as workspace package only |

```
Browser (Amplify)
  ├─ UI ──────────────► Amplify Hosting
  └─ REST + WSS ──────► API container (api.example.com)
```

Frontend never holds STT/LLM keys. Debate state authority lives on the API.

## Quick start (localhost)

```bash
# from repo root
cp .env.example .env
npm install

# terminal 1
npm run dev:api

# terminal 2
npm run dev:web
```

- Web: http://localhost:5173  
- API health: http://localhost:8080/health  
- OpenAPI-ish routes under `/v1`

## Workspaces

```
apps/web              Vite + React SPA
services/api          Fastify REST + WebSocket
packages/contracts    Shared types & event schemas (FE ↔ BE only dependency)
docs/                 Architecture notes
```

## Amplify (frontend)

Amplify builds **only** `apps/web`. See `amplify.yml`.

Prod env vars (Amplify console):

```
VITE_API_BASE_URL=https://api.yourdomain.com
VITE_WS_BASE_URL=wss://api.yourdomain.com
```

API is **not** powered by Amplify Hosting — deploy the Docker image from `services/api`.

## Scripts

| Command | Purpose |
|---------|---------|
| `npm run dev:web` | Vite SPA |
| `npm run dev:api` | API on :8080 |
| `npm run build` | contracts → api → web |
| `npm run build:web` | Amplify / static output in `apps/web/dist` |
| `npm run typecheck` | all workspaces |

## Next

1. Wire streaming STT behind `audio.chunk` WS events  
2. Claim extraction + coach stream  
3. Container deploy for API to AWS  
