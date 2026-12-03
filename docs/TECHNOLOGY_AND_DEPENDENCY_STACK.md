# Technology and Dependency Stack

## 1. Application Runtimes & Infrastructure

| Layer | Technology | Entrypoint / Config |
|---|---|---|
| Frontend | React 19.2, Vite 8, Tailwind CSS 4, Nginx 1.27 | `frontend/src/App.jsx`, `frontend/nginx.conf` |
| Backend API | Node.js 22+, Express 5.2, Mongoose 9.7, Socket.IO 4.8 | `backend/index.js`, `backend/app.js`, `backend/Dockerfile` |
| Auth | Supabase Auth (`@supabase/supabase-js`) | `backend/services/auth.service.js`, `frontend/src/pages/AuthPage.jsx` |
| Queue & Cache | Redis 7, BullMQ, `ioredis`, `rate-limit-redis` | `backend/queues/runQueue.js`, `backend/worker.js` |
| Agent | Python 3.11+, FastAPI, Uvicorn, LangGraph, Pydantic | `agent/main.py`, `agent/agents/planner_graph.py` |
| Sandbox | Docker Engine + `tecnativa/docker-socket-proxy` | `agent/agents/utils/docker_sandbox.py`, `sandbox/*.Dockerfile` |
| Database | MongoDB 7 | `backend/models/run_schema.js` |
| Git / GitHub | `@octokit/rest`, `simple-git`, `GitPython`, `PyGithub` | `backend/services/github.service.js`, `agent/git_utils/` |

## 2. Backend Libraries (`backend/package.json`)

- `express`, `helmet`, `compression`, `cors`, `dotenv`
- `mongoose` (atomic run transitions & trace storage)
- `bullmq`, `ioredis` (durable job queue, worker, Redis Socket.IO pub/sub)
- `express-rate-limit`, `rate-limit-redis` (read & mutation throttling)
- `@supabase/supabase-js` (verified-Gmail signup, OTP verification, session refresh, and Bearer JWT validation; requires Node.js 22+ native `WebSocket` in `backend/Dockerfile`)
- `socket.io`, `axios`, `@octokit/rest`, `simple-git`

## 3. Agent Libraries (`agent/requirements.txt`)

- `fastapi`, `uvicorn`, `pydantic`, `python-dotenv`, `requests`
- `langgraph`, `langchain-google-genai`, `langchain-ollama`, `langchain-nvidia-ai-endpoints`
- `gitpython`, `PyGithub`
- `docker` (Docker Engine Python SDK for sandbox container management)
- `pytest` (unit & regression suite)

## 4. LLM Providers

- **Google Gemini (`LLM_PROVIDER=gemini`)** — primary cloud model (`ResilientChatGoogleGenerativeAI` with pacing and 429/503 backoff).
- **NVIDIA Nemotron (`NVIDIA_FALLBACK_ENABLED=true`)** — `ContextVar`-isolated per-run sticky fallback when Gemini hits quota/availability errors.
- **Ollama (`LLM_PROVIDER=ollama`)** — local privacy-first inference (`ChatOllama`).
