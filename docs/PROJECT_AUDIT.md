# Project Audit

## 1. Scope

This audit covers the full application source, containerization setup, and automated tests across:
- `agent/`
- `backend/`
- `frontend/`
- `sandbox/`
- `docker-compose.yml` and `docs/`

## 2. Validation Summary

All checks verified against the current working tree:

| Check | Command | Result |
|---|---|---|
| Backend unit tests | `cd backend && npm test` | **18/18 passed** (`node --test`) |
| Agent unit tests | `cd agent && pytest -v` | **14/14 passed** (`pytest`) |
| Agent bytecode check | `cd agent && python -m compileall -q` | **Passed** |
| Frontend ESLint | `cd frontend && npm run lint` | **Passed (0 errors, 0 warnings)** |
| Frontend production build | `cd frontend && npm run build` | **Passed** |
| Docker Compose validation | `docker compose config --quiet` | **Valid** |
| Live container stack | `docker compose ps` + HTTP checks | **All services running & healthy** |

## 3. Security & Reliability Controls Verified

1. **Sandboxed Test Execution**: [docker_sandbox.py](../agent/agents/utils/docker_sandbox.py) isolates target-repo tests inside throwaway non-root containers (`--network=none`, empty `environment={}`, `cap_drop=["ALL"]`, memory/CPU/PID caps) accessed through `tecnativa/docker-socket-proxy`.
2. **Fail-Closed Authentication & Verified-Gmail User Auth**: Both `backend` ([auth.js](../backend/middleware/auth.js), [auth.service.js](../backend/services/auth.service.js), [env.js](../backend/config/env.js)) and `agent` ([main.py](../agent/main.py), [config.py](../agent/config.py)) reject empty keys at runtime, refuse to start if mandatory credentials are unset, and support Supabase Gmail confirmation + OTP verification (`REQUIRE_USER_AUTH=true`).
3. **Rate Limiting**: [rateLimit.js](../backend/middleware/rateLimit.js) limits read and LLM/GitHub mutation routes using Redis (with in-memory fallback for standalone tests).
4. **Durable Queue & Recovery**: BullMQ ([runQueue.js](../backend/queues/runQueue.js), [runWorker.js](../backend/workers/runWorker.js)) and [runRecovery.js](../backend/services/runRecovery.js) prevent lost or stranded runs across restarts.
5. **Atomic HITL & Safe Git Publishing**: [run.service.js](../backend/services/run.service.js) uses atomic `findOneAndUpdate` guards to prevent duplicate PRs; [github.service.js](../backend/services/github.service.js) uses `GIT_CONFIG_COUNT` header auth, configured commit identity, unique branch naming, and non-force pushes.
6. **Deterministic Structured Edits & Per-Run Workspaces**: [structured_edit.py](../agent/agents/utils/structured_edit.py) enforces unique matching and syntax checks per isolated `/workspaces/<runId>` directory.
7. **Concurrent Execution & Ordered Traces**: `ContextVar`-isolated fallback state in [llm_provider.py](../agent/llm/llm_provider.py), ordered FIFO callbacks in [execution_trace.py](../agent/agents/utils/execution_trace.py), and per-run serialized event updates in [run.service.js](../backend/services/run.service.js).

## 4. Known Operational Notes

- **Offline Sandbox Dependencies**: Because test sandbox containers disable networking (`--network=none`), target repositories requiring third-party packages not present in `sandbox/python.Dockerfile` or `sandbox/node.Dockerfile` would need custom sandbox images with those packages pre-installed.
- **Browser API Key Exposure**: In single-tenant setups without `SUPABASE_URL`/`SUPABASE_ANON_KEY`, `VITE_API_KEY` is bundled into frontend assets; for public multi-user deployments, enable Supabase Gmail verification (`REQUIRE_USER_AUTH=true`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`) and/or place the frontend behind an outer authentication proxy (OAuth2 Proxy, Cloudflare Access).
