"""Deterministic structured edit schemas and applier."""

import ast
import json
from typing import List, Optional, Tuple
from pydantic import BaseModel, Field


class SearchReplaceEdit(BaseModel):
    search: str = Field(
        description="Exact existing code snippet to replace (include 2-5 surrounding lines for uniqueness)"
    )
    replace: str = Field(
        description="Exact replacement code snippet"
    )


class StructuredFileEdit(BaseModel):
    should_modify: bool = Field(
        description="Whether the target file needs modification"
    )
    edits: List[SearchReplaceEdit] = Field(
        default_factory=list,
        description="Ordered list of deterministic search/replace edits to apply",
    )


def _find_unique_line_span(file_content: str, search_text: str) -> Optional[Tuple[int, int]]:
    """Find a unique span by matching whitespace-trimmed non-empty lines."""
    file_lines = file_content.splitlines(keepends=True)
    search_lines = search_text.splitlines()
    norm_search = [line.strip() for line in search_lines if line.strip()]

    if not norm_search or not file_lines:
        return None

    n_search = len(search_lines)
    if n_search > len(file_lines):
        return None

    matches: list[tuple[int, int]] = []
    for i in range(len(file_lines) - n_search + 1):
        window = file_lines[i : i + n_search]
        norm_window = [line.strip() for line in window if line.strip()]
        if norm_window == norm_search:
            matches.append((i, i + n_search))
            if len(matches) > 1:
                return None

    return matches[0] if len(matches) == 1 else None


def validate_file_syntax(file_path: str, content: str) -> Optional[str]:
    """Validate syntax deterministically for supported file extensions."""
    lower = file_path.lower()
    if lower.endswith(".py"):
        try:
            ast.parse(content, filename=file_path)
        except SyntaxError as err:
            return f"Python syntax error in {file_path} at line {err.lineno}: {err.msg}"
    elif lower.endswith(".json"):
        try:
            json.loads(content)
        except json.JSONDecodeError as err:
            return f"Invalid JSON in {file_path} at line {err.lineno}: {err.msg}"
    return None


def apply_structured_edits(
    original_content: str,
    edits: List[SearchReplaceEdit],
    file_path: str = "",
) -> Tuple[bool, str, Optional[str]]:
    """Apply SearchReplaceEdit blocks deterministically with strict uniqueness checks.

    Returns (success, updated_content, error_message).
    """
    if not edits:
        return False, original_content, "No structured edits provided while should_modify=True."

    updated = original_content

    for idx, edit in enumerate(edits, start=1):
        search = edit.search
        replace = edit.replace

        if not search:
            return False, original_content, f"Edit #{idx} has an empty search block."

        exact_count = updated.count(search)
        if exact_count == 1:
            updated = updated.replace(search, replace, 1)
            continue
        if exact_count > 1:
            return (
                False,
                original_content,
                f"Edit #{idx} for {file_path or 'file'} matched {exact_count} locations; include more surrounding context lines.",
            )

        # Normalize CRLF vs LF before giving up on exact match
        normalized_updated = updated.replace("\r\n", "\n")
        normalized_search = search.replace("\r\n", "\n")
        normalized_replace = replace.replace("\r\n", "\n")
        if normalized_updated.count(normalized_search) == 1:
            updated = normalized_updated.replace(normalized_search, normalized_replace, 1)
            continue

        # Fallback: unique whitespace-trimmed line window (no fuzzy threshold guessing)
        span = _find_unique_line_span(normalized_updated, normalized_search)
        if span is None:
            return (
                False,
                original_content,
                f"Edit #{idx} for {file_path or 'file'} could not be uniquely matched in file.",
            )

        lines = normalized_updated.splitlines(keepends=True)
        start_idx, end_idx = span
        replacement_with_nl = normalized_replace if normalized_replace.endswith("\n") or end_idx == len(lines) else normalized_replace + "\n"
        updated = "".join(lines[:start_idx]) + replacement_with_nl + "".join(lines[end_idx:])

    if updated == original_content:
        return False, original_content, f"Structured edits produced no net change in {file_path or 'file'}."

    syntax_error = validate_file_syntax(file_path, updated)
    if syntax_error:
        return False, original_content, syntax_error

    return True, updated, None
