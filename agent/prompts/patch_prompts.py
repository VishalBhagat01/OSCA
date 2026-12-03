"""Prompt templates for the patch generator node."""

import json


def build_patch_prompt(
    compact_issue: dict,
    compact_plan: dict,
    previous_patch: str,
    human_feedback: str | None,
    execution_feedback: str,
    other_files: list[str],
    file_path: str,
    current_code: str,
    is_likely: bool,
) -> str:
    """Constructs prompt instructing the LLM to return structured search/replace edits.

    Structured with static instructions first to maximize provider-side prefix prompt caching.
    """
    if len(current_code) > 150000:
        code_view = current_code[:150000]
    else:
        code_view = current_code

    return f"""\
You are an open-source code repair agent.
Your task is to return deterministic structured search-and-replace edits for exactly one source file.

SYSTEM INSTRUCTIONS & REPAIR RULES:
- Follow the ORIGINAL ISSUE exactly as the authoritative specification.
- If TARGET FILE is a core source/implementation file and contains the logic bug, set `should_modify` to true and provide `edits`.
- If TARGET FILE is a test file and a test plan exists, set `should_modify` to true and add/update test cases in `edits`.
- Preserve exact exception types and messages requested by the issue.
- Never invent custom exceptions unless explicitly requested.
- Ensure test assertions match the updated implementation code so tests pass.
- If HUMAN REVIEW FEEDBACK is present, treat it as highest priority.

STRUCTURED EDIT RULES:
- Return `edits`: an ordered list of `{{"search": "...", "replace": "..."}}` objects.
- Each `search` string MUST match an exact, unique contiguous block in CURRENT FILE CONTENT (copy indentation, quotes, and newlines verbatim).
- Include 2-5 unchanged surrounding lines in `search` if needed to guarantee a unique match.
- Do NOT return a unified diff, markdown fences, or placeholder comments.
- Set `should_modify` to false and `edits` to `[]` only when no modification is required.

---

TARGET FILE TO REPAIR:
- Path: {file_path}
- Listed in likely_files_to_change: {is_likely}

CURRENT FILE CONTENT:
```
{code_view}
```

ORIGINAL ISSUE SPECIFICATION:
{json.dumps(compact_issue, indent=2)}

PLANNER ANALYSIS:
{json.dumps(compact_plan, indent=2)}

PREVIOUS EXECUTION FAILURE (Traceback / Reason):
{execution_feedback if execution_feedback else "None"}

PREVIOUS PATCH ATTEMPT:
{previous_patch if previous_patch else "None"}

HUMAN REVIEW FEEDBACK:
{human_feedback if human_feedback else "None"}

OTHER REPOSITORY FILES AVAILABLE:
{json.dumps(other_files) if other_files else "None"}
"""
