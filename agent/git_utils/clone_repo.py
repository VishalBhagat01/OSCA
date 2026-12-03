"""Workspace cloning and per-run isolation helpers."""

import hashlib
import os
import re
import shutil
import time
from git import Repo


def get_repo_name(repo_url: str) -> str:
    return repo_url.rstrip("/").split("/")[-1].replace(".git", "")


def _sanitize_run_id(run_id: str | None) -> str:
    if not run_id:
        return ""
    return re.sub(r"[^a-zA-Z0-9_-]", "", str(run_id))[:48]


def clone_or_update_repo(repo_url: str, run_id: str | None = None) -> str:
    """Clone or update a repository into an isolated workspace.

    When *run_id* is provided, creates a dedicated per-run directory so
    concurrent worker jobs on the same repository never collide.
    """
    from config import settings

    repo_name = get_repo_name(repo_url)
    repo_key = hashlib.sha256(repo_url.encode("utf-8")).hexdigest()[:12]
    safe_run_id = _sanitize_run_id(run_id)

    base_dir = settings.repos_dir
    os.makedirs(base_dir, exist_ok=True)

    dir_name = f"{repo_name}-{repo_key}-{safe_run_id}" if safe_run_id else f"{repo_name}-{repo_key}"
    repo_path = os.path.join(base_dir, dir_name)
    git_dir = os.path.join(repo_path, ".git")

    if not os.path.exists(repo_path) or not os.path.isdir(git_dir):
        if os.path.exists(repo_path):
            shutil.rmtree(repo_path, ignore_errors=True)
        Repo.clone_from(
            repo_url,
            repo_path,
            depth=1,
            single_branch=True,
        )
    else:
        try:
            repo = Repo(repo_path, search_parent_directories=False)
            repo.git.reset("--hard")
            repo.remotes.origin.fetch(depth=1)
            default_branch = repo.active_branch.name
            repo.git.reset("--hard", f"origin/{default_branch}")
        except Exception:
            shutil.rmtree(repo_path, ignore_errors=True)
            Repo.clone_from(
                repo_url,
                repo_path,
                depth=1,
                single_branch=True,
            )

    return repo_path


def cleanup_workspace(repo_path: str) -> None:
    """Remove an ephemeral per-run repository workspace."""
    if repo_path and os.path.exists(repo_path):
        shutil.rmtree(repo_path, ignore_errors=True)


def cleanup_stale_workspaces(max_age_seconds: int = 7200) -> int:
    """Remove abandoned workspace directories older than *max_age_seconds*."""
    from config import settings

    base_dir = settings.repos_dir
    if not os.path.isdir(base_dir):
        return 0

    now = time.time()
    removed = 0
    for entry in os.scandir(base_dir):
        if not entry.is_dir():
            continue
        try:
            age = now - entry.stat().st_mtime
            if age > max_age_seconds:
                shutil.rmtree(entry.path, ignore_errors=True)
                removed += 1
        except OSError:
            continue
    return removed
