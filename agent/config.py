"""Centralized configuration module for the OSA Agent service.

Loads environment variables from .env and exposes typed, validated settings.
"""

import os
from dataclasses import dataclass, field
from pathlib import Path
from dotenv import load_dotenv

# Load .env file from agent root directory
load_dotenv(dotenv_path=Path(__file__).parent / ".env")


@dataclass(frozen=True)
class GeminiConfig:
    api_key: str = field(default_factory=lambda: os.getenv("GEMINI_API_KEY", ""))
    model: str = field(default_factory=lambda: os.getenv("GEMINI_MODEL", "gemini-2.5-flash"))
    temperature: float = field(
        default_factory=lambda: float(os.getenv("GEMINI_TEMPERATURE", "0.2"))
    )
    max_tokens: int = field(
        default_factory=lambda: int(os.getenv("GEMINI_MAX_TOKENS", "8192"))
    )
    pacing_seconds: float = field(
        default_factory=lambda: float(os.getenv("GEMINI_PACING_SECONDS", "2.0"))
    )


@dataclass(frozen=True)
class OllamaConfig:
    base_url: str = field(
        default_factory=lambda: os.getenv("OLLAMA_BASE_URL", "http://localhost:11434")
    )
    model: str = field(default_factory=lambda: os.getenv("OLLAMA_MODEL", "qwen2.5-coder:7b"))
    temperature: float = field(
        default_factory=lambda: float(os.getenv("OLLAMA_TEMPERATURE", "0.2"))
    )
    max_tokens: int = field(
        default_factory=lambda: int(os.getenv("OLLAMA_MAX_TOKENS", "8192"))
    )
    num_ctx: int = field(
        default_factory=lambda: int(os.getenv("OLLAMA_NUM_CTX", "16384"))
    )


@dataclass(frozen=True)
class NvidiaConfig:
    api_key: str = field(default_factory=lambda: os.getenv("NVIDIA_API_KEY", ""))
    model: str = field(
        default_factory=lambda: os.getenv("NVIDIA_MODEL", "nvidia/llama-3.1-nemotron-70b-instruct")
    )
    temperature: float = field(
        default_factory=lambda: float(os.getenv("NVIDIA_TEMPERATURE", "0.2"))
    )
    max_tokens: int = field(
        default_factory=lambda: int(os.getenv("NVIDIA_MAX_TOKENS", "8192"))
    )
    fallback_enabled: bool = field(
        default_factory=lambda: os.getenv("NVIDIA_FALLBACK_ENABLED", "true").lower() in ("true", "1", "yes")
    )


@dataclass(frozen=True)
class AgentSettings:
    llm_provider: str = field(
        default_factory=lambda: os.getenv("LLM_PROVIDER", "ollama").strip().lower()
    )
    agent_api_key: str = field(default_factory=lambda: os.getenv("AGENT_API_KEY", ""))
    frontend_origin: str = field(
        default_factory=lambda: os.getenv("FRONTEND_ORIGIN", "http://localhost:5173")
    )
    callback_allowed_hosts: str = field(
        default_factory=lambda: os.getenv("CALLBACK_ALLOWED_HOSTS", "localhost,127.0.0.1")
    )
    repos_dir: str = field(
        default_factory=lambda: os.getenv(
            "OSA_REPOS_DIR",
            os.getenv("CLONED_REPOS_DIR", str(Path(__file__).resolve().parent.parent / "cloned_repos"))
        )
    )
    github_token: str = field(default_factory=lambda: os.getenv("GITHUB_TOKEN", ""))
    llm_cache_enabled: bool = field(
        default_factory=lambda: os.getenv("LLM_CACHE_ENABLED", "true").lower() in ("true", "1", "yes")
    )
    llm_cache_max_entries: int = field(
        default_factory=lambda: int(os.getenv("LLM_CACHE_MAX_ENTRIES", "1000"))
    )
    sandbox_mode: str = field(
        default_factory=lambda: os.getenv("SANDBOX_MODE", "docker").strip().lower()
    )
    sandbox_python_image: str = field(
        default_factory=lambda: os.getenv("SANDBOX_PYTHON_IMAGE", "osa-sandbox-python:3.11")
    )
    sandbox_node_image: str = field(
        default_factory=lambda: os.getenv("SANDBOX_NODE_IMAGE", "osa-sandbox-node:20")
    )
    sandbox_timeout_seconds: int = field(
        default_factory=lambda: int(os.getenv("SANDBOX_TIMEOUT_SECONDS", "30"))
    )
    sandbox_mem_limit: str = field(
        default_factory=lambda: os.getenv("SANDBOX_MEM_LIMIT", "512m")
    )
    sandbox_cpus: float = field(
        default_factory=lambda: float(os.getenv("SANDBOX_CPUS", "1.0"))
    )
    sandbox_pids_limit: int = field(
        default_factory=lambda: int(os.getenv("SANDBOX_PIDS_LIMIT", "128"))
    )

    gemini: GeminiConfig = field(default_factory=GeminiConfig)
    ollama: OllamaConfig = field(default_factory=OllamaConfig)
    nvidia: NvidiaConfig = field(default_factory=NvidiaConfig)

    @property
    def allowed_origins(self) -> list[str]:
        return [origin.strip() for origin in self.frontend_origin.split(",") if origin.strip()]

    @property
    def allowed_callback_hosts(self) -> set[str]:
        return {host.strip() for host in self.callback_allowed_hosts.split(",") if host.strip()}


def validate_settings(cfg: AgentSettings | None = None) -> None:
    """Fail fast on startup if mandatory security credentials or provider keys are missing."""
    active_cfg = cfg or settings
    missing: list[str] = []

    if not active_cfg.agent_api_key or not active_cfg.agent_api_key.strip():
        missing.append("AGENT_API_KEY")

    if active_cfg.llm_provider == "gemini" and not active_cfg.gemini.api_key.strip():
        missing.append("GEMINI_API_KEY")

    if missing:
        raise RuntimeError(
            f"Missing required agent configuration: {', '.join(missing)}. "
            "Refusing to start with empty credentials."
        )


settings = AgentSettings()
