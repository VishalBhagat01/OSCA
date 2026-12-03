# OSA System Documentation

This folder documents the architecture, engineering decisions, security model, optimization catalog, and deployment guide for the **Sentra AI (OSA)** platform.

- [SYSTEM_ARCHITECTURE.md](SYSTEM_ARCHITECTURE.md) — runtime topology, Docker service graph, primary execution flow, run states, and component responsibilities.
- [DESIGN.md](DESIGN.md) — separation of concerns, LangGraph repair pipeline, deterministic structured edits, validation, and sandbox isolation.
- [DEPLOYMENT.md](DEPLOYMENT.md) — production-friendly Docker Compose deployment, environment setup, scaling workers, TLS/reverse proxy guidance, and troubleshooting.
- [AST_AND_SKELETON_LOGIC.md](AST_AND_SKELETON_LOGIC.md) — AST skeletonizer, generic fallback, and prompt integration.
- [TECHNOLOGY_AND_DEPENDENCY_STACK.md](TECHNOLOGY_AND_DEPENDENCY_STACK.md) — implemented runtimes, frameworks, queue/cache infrastructure, and LLM providers.
- [OPTIMIZATION_AND_PERFORMANCE.md](OPTIMIZATION_AND_PERFORMANCE.md) — implemented cost, latency, concurrency, and reliability optimizations.
- [PROJECT_AUDIT.md](PROJECT_AUDIT.md) — current audit status, verified test coverage, resolved risks, and remaining production considerations.
