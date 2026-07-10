# Amplify Hosting (frontend only)

## What goes to Amplify

| Ship to Amplify | Do not put on Amplify Hosting |
|-----------------|-------------------------------|
| `apps/web` Vite SPA build (`dist/`) | `services/api` debate engine |
| SPA rewrite rules | STT / LLM secrets |
| `VITE_API_BASE_URL` / `VITE_WS_BASE_URL` | WebSocket audio pipeline |

## Console setup

1. Hosting → Git provider → this repo  
2. Enable **My app is a monorepo** → app root `apps/web`  
3. Build settings use root `amplify.yml`  
4. Environment variables:

```
VITE_API_BASE_URL=https://api.yourdomain.com
VITE_WS_BASE_URL=wss://api.yourdomain.com
```

5. **Rewrites and redirects** (SPA):

```json
[
  {
    "source": "/<*>",
    "status": "404-200",
    "target": "/index.html"
  }
]
```

Amplify’s common SPA pattern (`404-200` or `200` rewrite) ensures `/rounds/:id` deep links work.

## Local parity

```bash
cp .env.example .env
npm install
npm run dev:api   # :8080
npm run dev:web   # :5173
```

## API on AWS (separate)

1. Build `services/api` Docker image → ECR  
2. Deploy App Runner or ECS Fargate  
3. Point Amplify `VITE_*` at that HTTPS/WSS origin  
4. Set API `CORS_ORIGINS` to the Amplify domain(s)
