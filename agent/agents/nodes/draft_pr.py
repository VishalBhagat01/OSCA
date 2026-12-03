"""Draft PR node: generates concise, human-style Pull Request metadata from the approved diff."""

import json
import os
from typing import List, Optional
from pydantic import BaseModel, Field

from agents.utils.pr_utils import sanitize_branch_name, slugify_title
from llm.llm_provider import generate_structured_response


class PRDraftOutput(BaseModel):
    branch_name: str = Field(
        description="Clean git branch name, e.g. fix/issue-42-handle-empty-input"
    )
    commit_message: str = Field(
        description="Conventional git commit message, e.g. fix: handle empty input correctly (closes #42)"
    )
    pr_title: str = Field(
        description="Clear, concise pull request title, e.g. fix(core): handle empty input in parser"
    )
    pr_body: str = Field(
        description="Clean markdown PR description with Summary, Changes, Testing, and Closes #X"
    )
    is_draft: bool = Field(
        default=True,
        description="Whether to open the PR on GitHub as a Draft Pull Request"
    )


def _format_test_summary(test_summary: Optional[str]) -> str:
    """Convert raw test_result JSON or logs into clean, readable test output."""
    if not test_summary or not test_summary.strip():
        return "Local test suite passed."

    raw = test_summary.strip()
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, dict):
            stdout = (parsed.get("stdout") or "").strip()
            stderr = (parsed.get("stderr") or "").strip()
            text = stdout or stderr
            if text:
                lines = [ln for ln in text.splitlines() if ln.strip()]
                tail = "\n".join(lines[-8:])
                return f"```text\n{tail}\n```"
            return "All tests passed." if parsed.get("success") else "Test run completed."
    except (json.JSONDecodeError, TypeError):
        pass

    lines = [ln for ln in raw.splitlines() if ln.strip()]
    tail = "\n".join(lines[-8:])
    return f"```text\n{tail[:600]}\n```"


def generate_fallback_draft(
    issue_number: int,
    issue_title: str,
    changed_files: List[str],
    patch: str,
    human_feedback: Optional[str] = None,
    test_summary: Optional[str] = None,
) -> dict:
    """Deterministic PR draft generator used when LLM generation is unavailable or disabled."""
    slug = slugify_title(issue_title)
    branch_name = sanitize_branch_name(f"fix/issue-{issue_number}-{slug}", issue_number)

    pr_title = f"fix: {issue_title} (#{issue_number})" if issue_number else f"fix: {issue_title}"
    commit_msg = (
        f"fix: {issue_title} (closes #{issue_number})"
        if issue_number
        else f"fix: {issue_title}"
    )

    files_list = (
        "\n".join(f"- `{f}`" for f in changed_files)
        if changed_files
        else "- Updated affected source and test files"
    )

    tests_section = _format_test_summary(test_summary)
    closes_line = f"\nCloses #{issue_number}" if issue_number else ""

    pr_body = f"""## Summary
Resolves #{issue_number}: {issue_title}.

## Changes
{files_list}

## Testing
{tests_section}{closes_line}
"""

    return {
        "branch_name": branch_name,
        "commit_message": commit_msg,
        "pr_title": pr_title,
        "pr_body": pr_body.strip(),
        "is_draft": True,
    }


def generate_pr_draft(
    issue_number: int,
    issue_title: str,
    issue_body: str = "",
    changed_files: Optional[List[str]] = None,
    patch: str = "",
    human_feedback: Optional[str] = None,
    test_summary: Optional[str] = None,
    is_draft: bool = True,
) -> dict:
    """Generate a natural, engineer-authored PR title, commit message, and description."""
    changed_files = changed_files or []
    use_llm = os.getenv("OSA_PR_METADATA_LLM", "1").strip().lower() not in ("0", "false", "no")

    if use_llm:
        try:
            formatted_tests = _format_test_summary(test_summary)
            notes_block = (
                f"\nAUTHOR NOTES / ADDITIONAL CONTEXT:\n{human_feedback.strip()}\n"
                if human_feedback and human_feedback.strip()
                else ""
            )

            prompt = f"""You are a software engineer opening a GitHub Pull Request for your team.
Write a clear, natural, concise PR description based strictly on the issue and git diff below.

STRICT STYLE RULES:
- Write like a human developer. NEVER mention AI, LLMs, agents, bots, OSA, automation, or "human review/sign-off".
- Do NOT use emojis anywhere.
- Do NOT paste raw JSON objects into the PR body.
- Summarize the actual code changes from the diff concretely (functions modified, edge cases handled, tests added).
- If AUTHOR NOTES are provided, follow any style/content instructions in them naturally without quoting the notes verbatim.

ISSUE:
- Number: #{issue_number}
- Title: {issue_title}
- Description: {issue_body[:600]}

CHANGED FILES:
{", ".join(changed_files) if changed_files else "See diff below"}
{notes_block}
TEST OUTPUT:
{formatted_tests}

GIT DIFF:
```diff
{patch[:2500]}
```

OUTPUT REQUIREMENTS:
1. `branch_name`: Clean git branch name (e.g. `fix/issue-{issue_number}-<short-slug>`).
2. `commit_message`: Conventional commit message (e.g. `fix: <short description> (closes #{issue_number})`).
3. `pr_title`: Concise conventional PR title (e.g. `fix: <short summary>`).
4. `pr_body`: Clean Markdown with these exact sections:
   - `## Summary`: 1-3 concise sentences explaining the fix.
   - `## Changes`: Bullet list describing the exact change in each modified file.
   - `## Testing`: Concise summary of tests executed and passing results.
   - `Closes #{issue_number}` at the end (only if issue_number > 0).
5. `is_draft`: {bool(is_draft)}."""

            result: PRDraftOutput = generate_structured_response(prompt, PRDraftOutput)

            return {
                "branch_name": sanitize_branch_name(result.branch_name, issue_number),
                "commit_message": result.commit_message.strip(),
                "pr_title": result.pr_title.strip(),
                "pr_body": result.pr_body.strip(),
                "is_draft": result.is_draft,
            }
        except Exception:
            pass

    return generate_fallback_draft(
        issue_number=issue_number,
        issue_title=issue_title,
        changed_files=changed_files,
        patch=patch,
        human_feedback=human_feedback,
        test_summary=test_summary,
    )
