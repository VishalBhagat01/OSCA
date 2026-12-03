# System Architecture

## 1. Overview

Sentra AI (OSA) is a containerized, multi-tier system that converts a GitHub issue into a tested, human-reviewed Draft Pull Request:

1. **React 19 Dashboard (`frontend`)** — served by Nginx, proxies `/api/*` and `/socket.io/*` dynamically (`resolver 127.0.0.11`) to `backend-api`, and provides HITL review controls.
2. **Node.js Control Plane (`backend-api`)** — Express 5 + Socket.IO server enforcing fail-closed `x-api-key` and Supabase verified-Gmail Bearer JWT auth, Redis-backed rate limiting, atomic Mongoose run transitions, and startup orphan recovery.
3. **Node.js Queue Worker (`backend-worker`)** — BullMQ worker consuming `osa-runs` jobs from Redis concurrently (`WORKER_CONCURRENCY`), invoking the Python agent, updating MongoDB, and broadcasting status updates via Redis pub/sub.
4. **Python LangGraph Agent (`agent`)** — FastAPI + LangGraph service that isolates each run in a per-run clone (`/workspaces/<runId>`), plans fixes with AST skeletons, applies deterministic structured edits, and executes repository tests inside throwaway Docker sandboxes.
5. **Infrastructure Services** — MongoDB 7, Redis 7, `tecnativa/docker-socket-proxy` (containers/images/post only), and minimal non-root sandbox images (`osa-sandbox-python:3.11`, `osa-sandbox-node:20`).

```mermaid
flowchart TB
    U["Operator Browser"] -->|HTTP / WebSocket| FE["Frontend (Nginx + React 19)"]
    FE -->|"/api/* & /socket.io/*"| API["Backend API (Express 5 + Socket.IO)"]

    API <-->|"Atomic State & History"| DB[("MongoDB 7")]
    API -->|"Enqueue Runs / Retries"| REDIS[("Redis 7 + BullMQ")]
    REDIS -->|"Consume Jobs"| WRK["Backend Worker"]
    WRK -->|"Redis Pub/Sub"| API

    WRK -->|"Fetch Issues & Open Draft PR"| GH["GitHub REST API"]
    WRK -->|"POST /analyze-issue (x-api-key)"| AG["Agent Service (FastAPI + LangGraph)"]
    AG -->|"Ordered Callbacks"| API

    AG -->|"Per-Run Clone (/workspaces/runId)"| WS[("Workspace Volume")]
    AG -->|"Container Lifecycle Only"| DSP["Docker Socket Proxy"]
    DSP -->|"put_archive + run --rm"| SBX["Throwaway Test Sandbox (--network=none, no secrets)"]
    AG -->|"LLM Calls"| LLM["Gemini / NVIDIA Fallback / Ollama"]
```

## 2. Runtime Components

### Frontend (`frontend/`)
- Routes declared in `frontend/src/App.jsx`: `/` (create run), `/history` (run list & stats), `/runs/:id` (live trace, patch diff, planner analysis, test results, HITL controls), `/login` (`AuthPage` Gmail signup/OTP/sign-in), and `/auth/callback` (`AuthCallback` email confirmation redirect).
- `frontend/nginx.conf` serves static assets with `1y` immutable caching on `/assets/`, `Cache-Control: no-store, no-cache, must-revalidate` on `index.html`, and proxies `/api/` and `/socket.io/` using Docker's embedded DNS resolver (`127.0.0.11 valid=10s`).

### Backend API & Worker (`backend/`)
- `backend/index.js` — validates required config, connects MongoDB & Redis, attaches Socket.IO + Redis pub/sub listener, reconciles orphaned runs, and starts Express.
- `backend/worker.js` & `backend/workers/runWorker.js` — standalone BullMQ worker process (`osa-runs` queue).
- `backend/services/auth.service.js`, `backend/controllers/auth.controller.js`, & `backend/routes/auth.route.js` — Supabase Auth integration enforcing configured Gmail domain checks (`AUTH_ALLOWED_EMAIL_DOMAINS`), email confirmation, OTP verification, and session refresh.
- `backend/middleware/auth.js` — fail-closed constant-time `x-api-key`, `x-agent-callback-token`, and Supabase verified-Gmail Bearer JWT verification.
- `backend/middleware/rateLimit.js` — Redis-backed `express-rate-limit` read and mutation limiters.
- `backend/services/run.service.js` — atomic `Run.findOneAndUpdate` HITL transitions (`approve`, `reject`, `retry`) and serialized per-run callback trace updates.
- `backend/services/github.service.js` — non-interactive `GIT_CONFIG_COUNT` HTTPS token auth, configured git commit identity, run-unique non-force branch push, automatic fork fallback (`resolvePushTarget`), and Draft PR creation.
- `backend/services/runRecovery.js` — startup reconciliation of stranded `running` or `publishing` runs without active BullMQ jobs.

### Python Agent (`agent/`)
- `agent/main.py` — FastAPI server with startup config validation, stale workspace pruning, and fail-closed `x-api-key` middleware.
- `agent/services/context_service.py` — clones into isolated per-run workspaces (`run_id`), scans/ranks files, runs LangGraph, and cleans up the workspace in `finally`.
- `agent/agents/nodes/patch_generator.py` & `agent/agents/utils/structured_edit.py` — concurrent structured `SearchReplaceEdit` generation with deterministic uniqueness and syntax checks.
- `agent/agents/utils/docker_sandbox.py` — packages target repo into an isolated, network-disabled, zero-secret throwaway container via `put_archive`.
- `agent/agents/utils/execution_trace.py` — single-dispatcher FIFO callback queue ensuring strict event ordering under concurrent runs.

## 3. Run State Model

`queued -> running -> awaiting_approval -> publishing -> completed`

Failure, retry, and recovery paths:
- `running -> failed` (pipeline exhaustion or crash recovery)
- `awaiting_approval -> rejected`
- `awaiting_approval -> queued -> running` (human retry with feedback)
- `publishing -> awaiting_approval` (atomic rollback on GitHub publish failure or startup recovery)
