# Design and Engineering Decisions

## 1. Separation of Concerns

- **Node.js (`backend-api` & `backend-worker`)** owns run persistence, BullMQ job durability, rate limiting, Socket.IO streaming, GitHub REST APIs, and safe non-force PR publishing.
- **Python (`agent`)** owns repository scanning, AST skeletonization, LangGraph planning/editing/validation, and isolated test execution.
- **React (`frontend`)** owns visualization and Human-in-the-Loop (HITL) sign-off.

## 2. LangGraph Repair Pipeline

```mermaid
flowchart TD
    P[Planner] -->|actionable| G[Patch Generator]
    P -->|clarification / not actionable| END1[End]
    G --> V[Validator]
    V -->|valid| A[Patch Applier]
    V -->|invalid and retries remain| G
    V -->|retry exhausted| END2[End]
    A -->|applied| T[Test Runner]
    A -->|failed and retries remain| G
    T -->|pass on first attempt| PRM[PR Metadata]
    T -->|pass on retry| AC[Acceptance Validator]
    T -->|fail and retries remain| G
    AC -->|pass| PRM
    AC -->|fail| G
    PRM --> END3[End]
```

## 3. Deterministic Structured Edits

Instead of asking the LLM for raw unified diffs or full-file rewrites, `patch_generator` requests Pydantic `StructuredFileEdit` payloads (`should_modify`, `edits: [{search, replace}]`):

1. `apply_structured_edits` checks that each `search` block matches **uniquely** (exact match first, CRLF-normalized second, whitespace-trimmed line window third — failing cleanly on missing or ambiguous blocks).
2. `validate_file_syntax` checks Python files with `ast.parse` and JSON files with `json.loads`.
3. `subprocess.run(["git", "diff"])` generates the unified diff cleanly with a guaranteed trailing newline.
4. `patch_applier` validates and applies the diff deterministically with `git apply --check --whitespace=fix` (binary file write to preserve line endings).

## 4. Sandboxed Target-Repo Execution

Running arbitrary test commands from untrusted repositories on the host risks exposing host environment variables and filesystem assets. `agent/agents/utils/docker_sandbox.py`:

- Streams only the target repository files (excluding `.git`, `node_modules`, `venv`, max 50 MB) into `/workspace` of a fresh container via `put_archive`.
- Enforces `network_disabled=True`, empty `environment={}`, `cap_drop=["ALL"]`, `security_opt=["no-new-privileges:true"]`, non-root `sandbox` user, memory/CPU/PID caps, and strict timeout kill + forced removal (`container.remove(force=True)`).
- Communicates through `tecnativa/docker-socket-proxy` with `VOLUMES=0`, `NETWORKS=0`, `EXEC=0`, `SYSTEM=0`, `SWARM=0`.

## 5. Concurrency & Trace Ordering

- Multiple issue runs execute concurrently via BullMQ (`WORKER_CONCURRENCY`) and per-run repository directories (`/workspaces/<runId>`).
- Per-run LLM fallback state (`gemini` → `nvidia-nemotron`) is isolated via `contextvars.ContextVar`, and multi-file patch synthesis propagates context copies into `ThreadPoolExecutor`.
- Trace callbacks use an ordered FIFO dispatcher queue (`execution_trace.py`) and a per-run async mutex (`withRunEventLock` in `run.service.js`) so concurrent events never drop or reorder statuses.
