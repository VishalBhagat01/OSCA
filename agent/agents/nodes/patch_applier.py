import os
from pathlib import Path
from agents.state import AgentState
from agents.utils.retry_trace import add_retry_trace
from agents.utils.execution_trace import add_execution_event
from agents.utils.fuzzy_patch import run_git_cmd, apply_fuzzy_patch


def apply_deterministic_patch(repo_path: str, patch_text: str) -> tuple[bool, str]:
    """Apply unified diff strictly via git apply without fuzzy guessing."""
    if not patch_text or not patch_text.strip():
        return False, "Patch is empty."

    root = Path(repo_path)
    patch_file = root / ".osa_temp.patch"
    normalized_patch = patch_text if patch_text.endswith("\n") else patch_text + "\n"
    try:
        patch_file.write_bytes(normalized_patch.encode("utf-8"))
        ok_check, out_check = run_git_cmd(
            ["git", "apply", "--check", "--whitespace=fix", str(patch_file.name)],
            repo_path,
        )
        if not ok_check:
            return False, f"Deterministic git apply check failed: {out_check}"

        ok_apply, out_apply = run_git_cmd(
            ["git", "apply", "--whitespace=fix", str(patch_file.name)],
            repo_path,
        )
        if not ok_apply:
            return False, f"Deterministic git apply failed: {out_apply}"

        return True, "Patch applied deterministically via git apply."
    finally:
        if patch_file.exists():
            try:
                patch_file.unlink()
            except Exception:
                pass


def patch_applier_node(state: AgentState) -> dict:
    """LangGraph node: apply patch deterministically (optional fuzzy fallback only if enabled)."""

    repo_path = state["repo_path"]
    proposed_patch = state.get("proposed_patch", {})
    patch = state.get("patch") or proposed_patch.get("diff", "")

    success, message = apply_deterministic_patch(repo_path, patch)
    if not success and os.getenv("OSA_ALLOW_FUZZY_PATCH", "").strip() == "1":
        success, message = apply_fuzzy_patch(repo_path, patch)

    if not success:
        error = f"Patch cannot be applied cleanly: {message}"
        return {
            "patch_applied": False,
            "patch_error": message,
            "validation_passed": False,
            "validation_error": error,
            "retry_trace": add_retry_trace(state, stage="patch_apply", error=error),
            "execution_trace": add_execution_event(
                state,
                node="patch_applier",
                status="failed",
                message=error,
                details={},
            ),
        }

    return {
        "patch_applied": True,
        "patch_error": None,
        "execution_trace": add_execution_event(
            state,
            node="patch_applier",
            status="success",
            message=message or "Patch applied deterministically.",
            details={},
        ),
    }
