<div align="center">

# Sentra AI (OSA)

**Autonomous Issue-to-Pull-Request Engineering Platform with Sandboxed Execution & Human-in-the-Loop Governance**

[![Node.js](https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![Python](https://img.shields.io/badge/Python-3.11%2B-3776AB?logo=python&logoColor=white)](https://www.python.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![FastAPI](https://img.shields.io/badge/FastAPI-Agent-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
[![LangGraph](https://img.shields.io/badge/LangGraph-Orchestration-1C3C3C)](https://langchain-ai.github.io/langgraph/)
[![Docker](https://img.shields.io/badge/Docker-Sandboxed-2496ED?logo=docker&logoColor=white)](https://www.docker.com/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](#license)

[Architecture](#-system-architecture) • [Demo](#-demo-walkthrough) • [Security & Reliability](#-security--production-hardening) • [Docker Quick Start](#-docker-compose-deployment-recommended) • [Deployment Docs](docs/DEPLOYMENT.md) • [Testing](#-testing)

</div>

---

## Overview

**Sentra AI (OSA)** converts GitHub issues into tested, deterministic, human-reviewed **Draft Pull Requests**.

It combines:
- A **React 19 / Vite** real-time review dashboard (`frontend/`)
- A **Node.js / Express + BullMQ** control plane, Redis-backed rate limiter, and worker service (`backend/`)
- A **Python / FastAPI + LangGraph** repair pipeline (`agent/`) that isolates each run in its own git workspace, generates deterministic structured edits, and executes repository tests inside **ephemeral, network-disabled Docker sandboxes**

---

## Demo Walkthrough

> **Drop-in Demo Slot:** Add a recorded screen capture (`docs/assets/demo.mp4` or `.gif`) or a hosted walkthrough URL below once recorded, and GitHub's README viewer will render the inline player automatically.

<!-- Replace with your GitHub drag-and-drop video URL or local asset, e.g.:
https://github.com/user-attachments/assets/<your-video-id>
-->

| Stage | What Happens in the UI & Pipeline |
|---|---|
| **1. Submit Issue** | Enter a GitHub repository URL and issue number (`POST /api/runs`). The API validates the URL, fetches issue metadata, persists the run in MongoDB (`queued`), and enqueues a durable BullMQ job. |
| **2. Live Agent Trace** | The worker invokes the FastAPI LangGraph agent with `run_id`. Real-time node events (`workspace`, `codebase_scanner`, `planner`, `patch_generator`, `validator`, `patch_applier`, `test_runner`, `pr_metadata_generator`) stream to the UI over Socket.IO. |
| **3. Sandboxed Verification** | Target repo tests run inside a throwaway container (`osa-sandbox-python:3.11` or `osa-sandbox-node:20`) with `--network=none` and zero host credentials. |
| **4. Human Review Gate** | Run pauses at `awaiting_approval`. Inspect the generated unified diff, test output, and planner reasoning — then **Approve & Draft PR**, **Retry with feedback**, or **Reject**. |
| **5. Safe Draft PR** | Atomic approval transitions `awaiting_approval -> publishing`, generates concise PR metadata, pushes a run-unique branch (auto-forking cross-repo targets when direct push lacks permission) without `--force`, and opens a GitHub **Draft Pull Request**. |

---

## System Architecture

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
    AG -->|"Signed Callbacks"| API

    AG -->|"Per-Run Clone (/workspaces/runId)"| WS[("Workspace Volume")]
    AG -->|"Container Lifecycle Only"| DSP["Docker Socket Proxy"]
    DSP -->|"put_archive + run --rm"| SBX["Throwaway Test Sandbox (--network=none, no secrets)"]
    AG -->|"LLM Calls"| LLM["Gemini / NVIDIA Fallback / Ollama"]
```

---

## Security & Production Hardening

- **Ephemeral Docker Test Sandboxing**: Untrusted repository test suites (`pytest`, `npm test`) never run directly on the host. [`docker_sandbox.py`](agent/agents/utils/docker_sandbox.py) packages the workspace via `put_archive` into a non-root throwaway container with `network_disabled=True`, empty `environment={}`, `cap_drop=["ALL"]`, `no-new-privileges`, memory/CPU/PID limits, and forced cleanup on exit or timeout.
- **Least-Privilege Socket Proxy**: In Docker Compose, `agent` talks to `tecnativa/docker-socket-proxy` (`CONTAINERS=1`, `POST=1`, `IMAGES=1`, `VOLUMES=0`, `NETWORKS=0`, `EXEC=0`) instead of mounting the raw Docker socket directly.
- **Fail-Closed Auth & Startup Validation**: Services refuse to boot if `API_KEY`, `AGENT_API_KEY`, `AGENT_CALLBACK_TOKEN`, `GITHUB_TOKEN`, or active provider keys are empty. Middleware in [`auth.js`](backend/middleware/auth.js) and [`main.py`](agent/main.py) verifies tokens with constant-time comparisons.
- **Supabase Gmail Email Verification & User Auth**: [`auth.service.js`](backend/services/auth.service.js), [`auth.controller.js`](backend/controllers/auth.controller.js), and [`auth.route.js`](backend/routes/auth.route.js) enforce Gmail signup/login gated by Supabase email confirmation and OTP verification, paired with [`AuthPage.jsx`](frontend/src/pages/AuthPage.jsx) and [`AuthCallback.jsx`](frontend/src/pages/AuthCallback.jsx) on the frontend.
- **Redis-Backed Rate Limiting**: [`rateLimit.js`](backend/middleware/rateLimit.js) enforces separate read and LLM/GitHub mutation rate limits to prevent credit exhaustion.
- **Durable BullMQ Queue & Startup Recovery**: Runs are queued in Redis via [`runQueue.js`](backend/queues/runQueue.js) and processed by [`runWorker.js`](backend/workers/runWorker.js). On startup, [`runRecovery.js`](backend/services/runRecovery.js) reconciles runs stranded in `running` or `publishing`.
- **Atomic HITL Transitions & Auto-Fork Non-Force Push**: `approveRunService`, `rejectRunService`, and `retryRunService` in [`run.service.js`](backend/services/run.service.js) use atomic `Run.findOneAndUpdate(...)` guards to prevent duplicate PRs from double-clicks. [`github.service.js`](backend/services/github.service.js) pushes run-unique branches with `force = false` and automatically forks external repositories when direct push permission is unavailable.
- **Deterministic Structured Edits**: [`patch_generator.py`](agent/agents/nodes/patch_generator.py) and [`structured_edit.py`](agent/agents/utils/structured_edit.py) require unique `SearchReplaceEdit` matches and validate Python/JSON syntax before computing `git diff` inside per-run workspaces.

---

## Core Engineering Capabilities

- **Multi-Provider LLM Factory + Sticky Fallback**: Supports **Google Gemini** (`langchain-google-genai`) with automatic sticky fallback to **NVIDIA Nemotron** on quota/rate errors, or offline **Ollama** (`qwen2.5-coder`).
- **AST Skeletonizer**: Collapses function/class bodies while preserving signatures, type hints, and docstrings to shrink planner context overhead.
- **Targeted Test Impact Analysis (TIA)**: On retry iterations, targets the modified test file directly instead of running the full suite.
- **Draft PR Governance**: All automated PRs default to `draft: true` and incorporate human reviewer sign-off notes.

---

## Project Structure

```text
OSA/
├── agent/                          # Python 3.11+ FastAPI & LangGraph Service
│   ├── agents/
│   │   ├── nodes/                  # planner, patch_generator, validators, patch_applier,
│   │   │                           # test_runner, acceptance_validator, pr_metadata_generator, draft_pr
│   │   ├── utils/                  # docker_sandbox.py, structured_edit.py, fuzzy_patch.py, execution_trace.py
│   │   ├── planner_graph.py        # LangGraph state machine & retry routing
│   │   └── issue_analyzer.py       # Pipeline invocation & state normalization
│   ├── git_utils/                  # Per-run clone/cleanup, AST skeletonizer, file selector
│   ├── llm/                        # Gemini, Ollama, NVIDIA fallback & prompt cache
│   ├── prompts/                    # Planner, structured-edit patch, and acceptance prompts
│   ├── services/context_service.py # Workspace lifecycle & orchestration
│   ├── tests/test_hardening.py     # Pytest unit suite (14 tests)
│   ├── Dockerfile
│   └── main.py
│
├── backend/                        # Node.js 22+ Express API & BullMQ Worker
│   ├── config/                     # env.js (startup validation), db.js, redis.js, cors.js
│   ├── controllers/                # run.controller.js, auth.controller.js
│   ├── middleware/                 # auth.js (fail-closed + Supabase JWT), rateLimit.js
│   ├── models/                     # run_schema.js
│   ├── queues/                     # runQueue.js (BullMQ)
│   ├── routes/                     # run.route.js, auth.route.js
│   ├── workers/                    # runWorker.js
│   ├── services/                   # auth.service.js, run.service.js, github.service.js, runRecovery.js, socket.service.js
│   ├── tests/securityAndGuards.test.js # Node test suite (18 tests)
│   ├── Dockerfile                  # node:22-alpine (native WebSocket for Supabase)
│   ├── index.js                    # HTTP + Socket.IO API server
│   └── worker.js                   # Standalone BullMQ worker entrypoint
│
├── frontend/                       # React 19 + Vite 8 + Tailwind CSS Dashboard
│   ├── src/                        # Pages (Home, History, RunDetails, AuthPage, AuthCallback), AuthContext & HITL components
│   ├── nginx.conf                  # SPA routing (no-store index.html) + /api & /socket.io reverse proxy
│   └── Dockerfile
│
├── sandbox/                        # Minimal non-root test execution images
│   ├── python.Dockerfile
│   └── node.Dockerfile
│
├── docs/                           # Architecture, audit, and design docs
├── docker-compose.yml              # Full production-style multi-container stack
└── .env.docker.example             # Root environment template
```

---

## Docker Compose Deployment (Recommended)

### Prerequisites
- **Docker Desktop** or **Docker Engine** with Compose v2

### 1. Configure Root Environment

```powershell
Copy-Item .env.docker.example .env
```

Edit `.env` and fill in your credentials (`API_KEY`, `AGENT_API_KEY`, `AGENT_CALLBACK_TOKEN`, `GITHUB_TOKEN`, and `GEMINI_API_KEY` or `OLLAMA_*`). To enable Gmail authentication and verification via Supabase, also set `SUPABASE_URL` (project base URL, e.g. `https://<ref>.supabase.co`), `SUPABASE_ANON_KEY`, `AUTH_EMAIL_REDIRECT_TO`, and `REQUIRE_USER_AUTH=true`.

### 2. Build Sandbox Images & Start All Services

```powershell
# Build the isolated Python and Node test sandbox images
docker compose --profile sandbox build

# Build and start MongoDB, Redis, Docker Socket Proxy, Agent, Backend API, Worker, and Frontend
docker compose up -d --build
```

Open `http://localhost:8080` (or `http://localhost:${APP_PORT}`).

Useful operational commands:

```powershell
docker compose ps
docker compose logs -f backend-api backend-worker agent
docker compose down
```

---

## Local Development Setup

### Prerequisites
- **Node.js** v22+
- **Python** v3.11+
- **MongoDB** & **Redis** running locally
- **Git** on `PATH`
- **Docker** (or set `SANDBOX_MODE=local` in `agent/.env` for non-Docker local runs)

### 1. Configure Service `.env` Files

Copy the examples in `backend/.env.example`, `agent/.env.example`, and `frontend/.env.example` to `.env` in each folder and ensure `API_KEY`, `AGENT_API_KEY`, `AGENT_CALLBACK_TOKEN`, `GITHUB_TOKEN`, and `VITE_API_KEY` are populated (services fail fast on startup if required keys are empty).

### 2. Start Services

```powershell
# Terminal 1 — Python Agent
cd agent
.\venv\Scripts\Activate.ps1
pip install -r requirements.txt
uvicorn main:app --reload --port 8000

# Terminal 2 — Backend API (with embedded worker via EMBEDDED_WORKER=true, or run `npm run worker` separately)
cd backend
npm install
npm start

# Terminal 3 — Frontend Dashboard
cd frontend
npm install
npm run dev
```

---

## Testing

### Backend Unit Tests (Node Test Runner)

```powershell
cd backend
npm test
```
Executes **18 unit tests** in [`securityAndGuards.test.js`](backend/tests/securityAndGuards.test.js) covering fail-closed auth, verified Gmail Bearer JWT auth, Supabase Gmail auth/OTP flows, startup validation, rate limiting (`429`), concurrent approve locking (`409`), non-force `pushBranch`, git commit identity, non-interactive token auth, auto-fork cross-repo PR targeting, serialized concurrent trace callbacks, orphan run recovery, and `/health`.

### Agent Unit Tests (Pytest)

```powershell
cd agent
python -m pytest -v
```
Executes **14 unit tests** in [`test_hardening.py`](agent/tests/test_hardening.py) covering startup credential checks, fail-closed FastAPI auth, deterministic `SearchReplaceEdit` validation, trailing-newline diff application, `ContextVar` fallback isolation, Docker sandbox isolation/timeout cleanup (mocked Docker client), test command detection, LangGraph routing, and clean human-style Draft PR fallback formatting.

### Frontend Lint & Build

```powershell
cd frontend
npm run lint
npm run build
```

---

## Documentation

For detailed architecture, design rationale, optimization notes, audit verification, and production deployment instructions, see [docs/README.md](docs/README.md) and [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

---

## License

This project is licensed under the MIT License.
