"""Ephemeral Docker container sandbox for executing untrusted repository tests."""

import io
import os
import tarfile
from pathlib import Path
from typing import Any

from config import settings

EXCLUDED_DIRS = frozenset({
    ".git",
    "node_modules",
    "__pycache__",
    ".venv",
    "venv",
    ".pytest_cache",
})
MAX_ARCHIVE_BYTES = 50 * 1024 * 1024  # 50 MB safety cap


def build_repo_tar_bytes(repo_path: str) -> bytes:
    """Package target repository workspace into an in-memory tar archive."""
    root = Path(repo_path)
    buf = io.BytesIO()
    total_size = 0

    with tarfile.open(fileobj=buf, mode="w") as tar:
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = [d for d in dirnames if d not in EXCLUDED_DIRS]
            for filename in filenames:
                full_path = Path(dirpath) / filename
                try:
                    file_size = full_path.stat().st_size
                except OSError:
                    continue

                total_size += file_size
                if total_size > MAX_ARCHIVE_BYTES:
                    raise ValueError("Repository workspace exceeds 50 MB sandbox archive limit.")

                rel_path = full_path.relative_to(root).as_posix()
                tar.add(str(full_path), arcname=rel_path, recursive=False)

    return buf.getvalue()


def normalize_sandbox_command(command: list[str]) -> list[str]:
    """Translate host-specific executable names into Linux container equivalents."""
    if not command:
        return command

    cmd = list(command)
    first = Path(cmd[0]).name.lower()
    if first.startswith("python"):
        cmd[0] = "python"
    elif first in ("npm.cmd", "npm"):
        cmd[0] = "npm"
    elif first in ("npx.cmd", "npx"):
        cmd[0] = "npx"
    return cmd


def select_sandbox_image(command: list[str]) -> str:
    """Select appropriate minimal runtime image for the detected test command."""
    if not command:
        return settings.sandbox_python_image
    first = Path(command[0]).name.lower()
    if first.startswith("npm") or first.startswith("node") or first.startswith("npx"):
        return settings.sandbox_node_image
    return settings.sandbox_python_image


def evaluate_test_outcome(return_code: int | None, stdout: str, stderr: str) -> bool:
    """Determine test pass/fail including pytest exit code 5 (no tests collected)."""
    if return_code is None:
        return False
    stdout_lower = (stdout or "").lower()
    no_tests_collected = (
        return_code == 5
        or "collected 0 items" in stdout_lower
        or "no tests ran" in stdout_lower
    )
    return (return_code == 0) or no_tests_collected


def run_in_docker_sandbox(
    command: list[str],
    repo_path: str,
    docker_client: Any = None,
) -> dict:
    """Execute tests inside an isolated, zero-secret, network-disabled container."""
    import docker

    client = docker_client or docker.from_env()
    sandbox_cmd = normalize_sandbox_command(command)
    image = select_sandbox_image(sandbox_cmd)
    timeout = settings.sandbox_timeout_seconds
    container = None

    try:
        tar_bytes = build_repo_tar_bytes(repo_path)

        container = client.containers.create(
            image=image,
            command=sandbox_cmd,
            working_dir="/workspace",
            network_disabled=True,
            environment={},
            mem_limit=settings.sandbox_mem_limit,
            nano_cpus=int(settings.sandbox_cpus * 1_000_000_000),
            pids_limit=settings.sandbox_pids_limit,
            cap_drop=["ALL"],
            security_opt=["no-new-privileges:true"],
            tty=False,
            stdin_open=False,
        )

        container.put_archive("/workspace", tar_bytes)
        container.start()

        try:
            wait_res = container.wait(timeout=timeout)
            return_code = wait_res.get("StatusCode", 1)
        except Exception:
            try:
                container.kill()
            except Exception:
                pass
            stdout = container.logs(stdout=True, stderr=False).decode("utf-8", errors="replace")
            return {
                "success": False,
                "stdout": stdout,
                "stderr": f"Test command timed out in sandbox after {timeout} seconds.",
                "return_code": None,
            }

        stdout = container.logs(stdout=True, stderr=False).decode("utf-8", errors="replace")
        stderr = container.logs(stdout=False, stderr=True).decode("utf-8", errors="replace")
        success = evaluate_test_outcome(return_code, stdout, stderr)

        return {
            "success": success,
            "stdout": stdout,
            "stderr": stderr,
            "return_code": return_code,
        }

    except Exception as error:
        return {
            "success": False,
            "stdout": "",
            "stderr": f"Sandbox execution failed: {error}",
            "return_code": None,
        }
    finally:
        if container is not None:
            try:
                container.remove(force=True)
            except Exception:
                pass
