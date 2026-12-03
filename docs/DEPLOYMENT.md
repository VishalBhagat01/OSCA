# Deployment Guide

## 1. Architecture Topology

The Compose stack ([docker-compose.yml](../docker-compose.yml)) isolates all internal services on `osa_internal` and exposes only the `frontend` Nginx port (`${APP_PORT:-8080}:80`).

| Service | Image / Build | Internal Port | Role |
|---|---|---|---|
| `frontend` | `frontend/Dockerfile` | `80` (mapped to `${APP_PORT:-8080}`) | Serves React SPA + reverse-proxies `/api/` and `/socket.io/` |
| `backend-api` | `backend/Dockerfile` | `5000` | Express REST API, Socket.IO, auth, rate limits, PR publishing |
| `backend-worker` | `backend/Dockerfile` (`node worker.js`) | — | BullMQ job consumer running issue analysis concurrently |
| `agent` | `agent/Dockerfile` | `8000` | FastAPI + LangGraph repair pipeline |
| `docker-socket-proxy` | `tecnativa/docker-socket-proxy` | `2375` | Least-privilege Docker API proxy for sandbox containers |
| `mongodb` | `mongo:7` | `27017` | Persistent run history, traces, and review records |
| `redis` | `redis:7-alpine` | `6379` | BullMQ queue, distributed rate-limit store, Socket.IO pub/sub |
| `sandbox-python` / `sandbox-node` | `sandbox/*.Dockerfile` | — | Ephemeral `--network=none` non-root test execution images |

## 2. Production Preparation Checklist

1. **Configure root `.env`** from [`.env.docker.example`](../.env.docker.example):
   - Generate strong distinct random strings for `API_KEY`, `AGENT_API_KEY`, and `AGENT_CALLBACK_TOKEN`.
   - Set `GITHUB_TOKEN` with `repo` and `pull_requests: write` scopes.
   - Set `GEMINI_API_KEY` (or configure `LLM_PROVIDER=ollama` + `OLLAMA_BASE_URL`).
   - Set `FRONTEND_ORIGIN` to your deployed origin(s) (e.g. `https://osa.yourdomain.com`).
   - *(Optional / Recommended for multi-user deployment)* Configure Supabase Gmail verification:
     - Set `SUPABASE_URL` (project base URL, `https://<project-ref>.supabase.co`, without `/rest/v1/`) and `SUPABASE_ANON_KEY` in root `.env`.
     - Set `REQUIRE_USER_AUTH=true` and `AUTH_ALLOWED_EMAIL_DOMAINS=gmail.com`.
     - Set `AUTH_EMAIL_REDIRECT_TO=https://osa.yourdomain.com/auth/callback` (and add that URL under **Supabase Dashboard → Authentication → URL Configuration → Redirect URLs**).
     - Enable **Confirm email** in **Supabase Dashboard → Authentication → Providers → Email**.
     - *(Note: `backend/Dockerfile` uses `node:22-alpine` for native `WebSocket` support required by `@supabase/supabase-js`, and `frontend/nginx.conf` disables caching on `index.html` so auth routes load immediately after rebuilds.)*
   - Optionally customize `GIT_AUTHOR_NAME` and `GIT_AUTHOR_EMAIL` for PR commits.
2. **Build sandbox images first** (required whenever sandbox Dockerfiles change):
   ```bash
   docker compose --profile sandbox build
   ```
3. **Start the full stack**:
   ```bash
   docker compose up -d --build
   ```
4. **Verify all containers are healthy**:
   ```bash
   docker compose ps
   ```

## 3. Reverse Proxy & TLS (Public Hosting)

If deploying to a VPS or cloud VM behind Caddy, Nginx, or a cloud Load Balancer:
- Terminate HTTPS/TLS at the outer proxy and forward traffic to `127.0.0.1:${APP_PORT}`.
- Enable WebSocket upgrade headers (`Upgrade`, `Connection`) for `/socket.io/`.
- Because `VITE_API_KEY` is bundled into frontend static assets for convenience in single-tenant setups, put a public deployment behind an auth gate (OAuth2 Proxy, Cloudflare Access, or Basic Auth) rather than exposing the dashboard openly to the internet.

## 4. Scaling & Maintenance

- **Worker Concurrency:** Adjust `WORKER_CONCURRENCY` (default `4`) or scale workers horizontally (`docker compose up -d --scale backend-worker=2`).
- **Workspace Cleanup:** `agent` removes each `/workspaces/<runId>` directory in `finally` and prunes abandoned directories older than 2 hours on startup.
- **Updating Services:** Always recreate containers cleanly after rebuilding images:
  ```bash
  docker compose up -d --build --force-recreate
  ```
