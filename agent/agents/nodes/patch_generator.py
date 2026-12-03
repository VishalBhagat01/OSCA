"""Patch generator node: synthesizes deterministic structured edits across target files using LLM."""

import contextvars
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
import subprocess

# pyrefly: ignore [missing-import]
from git import Repo

from agents.state import AgentState
from agents.nodes.validators import is_test_file
from agents.utils.structured_edit import (
    StructuredFileEdit,
    apply_structured_edits,
)
from llm.llm_provider import generate_structured_response, get_active_provider_name
from agents.utils.execution_trace import add_execution_event, emit_trace_event
from agents.utils.retry_trace import add_retry_trace
from prompts.patch_prompts import build_patch_prompt
from constants import (
    NODE_PATCH_GENERATOR,
    STATUS_RUNNING,
    STATUS_SUCCESS,
    STATUS_FAILED,
)


def generate_file_edit(
    state: AgentState,
    file_data: dict,
    execution_feedback: str,
    human_feedback: str | None,
    previous_result: dict | None,
    repository_context: dict,
) -> StructuredFileEdit:
    plan = state.get("plan", {})
    file_path = file_data["path"]

    likely_files = [
        item.get("path") if isinstance(item, dict) else item
        for item in plan.get("likely_files_to_change", [])
    ]
    is_likely = file_path in likely_files

    previous_patch = ""
    if previous_result and state.get("retry"):
        proposed_patch = previous_result.get("proposed_patch", {})
        diff = proposed_patch.get("diff") or proposed_patch.get("patch", "")
        previous_patch = diff[:800] + ("\n... [truncated]" if len(diff) > 800 else "")

    issue = state.get("issue", {})
    compact_issue = {
        "number": issue.get("number"),
        "title": issue.get("title", ""),
        "body": (issue.get("body") or "")[:1000],
    }

    compact_plan = {
        "summary": plan.get("summary", ""),
        "root_cause": plan.get("root_cause_hypothesis", ""),
        "implementation_plan": plan.get("implementation_plan", [])[:4],
        "test_plan": plan.get("test_plan", [])[:2],
    }

    current_code = repository_context.get(file_path, file_data.get("content", ""))
    other_files = [p for p in repository_context.keys() if p != file_path][:5]

    prompt = build_patch_prompt(
        compact_issue=compact_issue,
        compact_plan=compact_plan,
        previous_patch=previous_patch,
        human_feedback=human_feedback,
        execution_feedback=execution_feedback,
        other_files=other_files,
        file_path=file_path,
        current_code=current_code,
        is_likely=is_likely,
    )

    return generate_structured_response(prompt, StructuredFileEdit)


def _process_single_file(
    state: AgentState,
    file_data: dict,
    execution_feedback: str,
    human_feedback: str | None,
    previous_result: dict | None,
    repository_context: dict,
) -> tuple[str, str | None, str | None]:
    file_path = file_data["path"]
    edit_plan = generate_file_edit(
        state=state,
        file_data=file_data,
        execution_feedback=execution_feedback,
        human_feedback=human_feedback,
        previous_result=previous_result,
        repository_context=repository_context,
    )

    if not edit_plan.should_modify:
        return file_path, None, None

    original_content = repository_context.get(file_path, "")
    ok, updated_content, error_msg = apply_structured_edits(
        original_content=original_content,
        edits=edit_plan.edits,
        file_path=file_path,
    )
    if not ok:
        return file_path, None, error_msg

    return file_path, updated_content, None


def generate_patch(state: AgentState) -> dict:
    repo_path = Path(state["repo_path"])
    repo = Repo(repo_path, search_parent_directories=False)

    allowed_files = {fp.replace("\\", "/").strip().lower() for fp in state.get("selected_files", [])}
    relevant_files = state.get("codebase", {}).get("relevant_files", [])
    retry_trace = state.get("retry_trace", [])
    raw_error = retry_trace[-1].get("error", "") if retry_trace else ""
    if len(raw_error) > 1000:
        execution_feedback = "... [startup log truncated]\n" + raw_error[-1000:]
    else:
        execution_feedback = raw_error

    human_feedback = state.get("feedback")
    previous_result = state.get("previous_result")

    try:
        repo.git.reset("--hard", "HEAD")

        repository_context = {
            file_data["path"]: (repo_path / file_data["path"]).read_text(encoding="utf-8")
            for file_data in relevant_files
            if (repo_path / file_data["path"]).is_file()
        }

        plan = state.get("plan", {})
        likely_items = plan.get("likely_files_to_change", [])
        likely_file_paths = set()
        for item in likely_items:
            if isinstance(item, dict) and item.get("path"):
                likely_file_paths.add(item["path"].replace("\\", "/").strip().lower())
            elif isinstance(item, str) and item.strip():
                likely_file_paths.add(item.replace("\\", "/").strip().lower())

        source_candidates = []
        test_candidates = []

        for fd in relevant_files:
            fd_norm = fd["path"].replace("\\", "/").strip().lower()
            if fd_norm not in allowed_files:
                continue
            p = fd["path"].replace("\\", "/").strip().lower()
            is_likely = p in likely_file_paths
            if is_test_file(fd["path"]):
                test_candidates.append((is_likely, fd))
            else:
                source_candidates.append((is_likely, fd))

        source_candidates.sort(key=lambda x: x[0], reverse=True)
        test_candidates.sort(key=lambda x: x[0], reverse=True)

        current_retry = state.get("retry_count", 0)
        last_stage = retry_trace[-1].get("stage", "") if retry_trace else ""

        files_to_process = []
        if source_candidates:
            files_to_process.append(source_candidates[0][1])

        test_plan = plan.get("test_plan", [])
        should_include_test = (
            test_plan
            and test_candidates
            and (current_retry == 0 or last_stage == "test_syntax")
        )
        if should_include_test:
            files_to_process.append(test_candidates[0][1])

        if not files_to_process:
            files_to_process = [
                fd for fd in relevant_files if fd["path"].replace("\\", "/").strip().lower() in allowed_files
            ][:1 if current_retry > 0 else 2]

        # Generate structured edits concurrently across target files (propagating ContextVars)
        max_workers = min(max(len(files_to_process), 1), 3)

        results: dict[str, str | None] = {}
        edit_errors: list[str] = []

        if max_workers <= 1:
            for file_data in files_to_process:
                file_path, content, err_msg = _process_single_file(
                    state,
                    file_data,
                    execution_feedback,
                    human_feedback,
                    previous_result,
                    repository_context,
                )
                results[file_path] = content
                if err_msg:
                    edit_errors.append(err_msg)
        else:
            with ThreadPoolExecutor(max_workers=max_workers) as pool:
                futures = {
                    pool.submit(
                        contextvars.copy_context().run,
                        _process_single_file,
                        state,
                        file_data,
                        execution_feedback,
                        human_feedback,
                        previous_result,
                        repository_context,
                    ): file_data["path"]
                    for file_data in files_to_process
                }
                for future in as_completed(futures):
                    file_path, content, err_msg = future.result()
                    results[file_path] = content
                    if err_msg:
                        edit_errors.append(err_msg)

        if edit_errors:
            return {
                "patch": "",
                "patch_generation_error": "; ".join(edit_errors),
            }

        for file_path, content in results.items():
            if content is None:
                continue
            target_file = repo_path / file_path
            target_file.write_text(content, encoding="utf-8")

        diff_proc = subprocess.run(
            ["git", "diff"],
            cwd=str(repo_path),
            capture_output=True,
            check=False,
        )
        diff = diff_proc.stdout.decode("utf-8", errors="replace")
        if diff.strip() and not diff.endswith("\n"):
            diff += "\n"

        return {
            "patch": diff,
            "patch_generation_error": (
                None if diff else "Model generated no file changes."
            ),
        }

    except Exception as error:
        return {
            "patch": "",
            "patch_generation_error": f"Patch generation failed: {error}",
        }

    finally:
        try:
            repo.git.reset("--hard", "HEAD")
        except Exception:
            pass


def patch_generator_node(state: AgentState) -> dict:
    current_retry = state.get("retry_count", 0) + 1

    emit_trace_event(
        state,
        node=NODE_PATCH_GENERATOR,
        status=STATUS_RUNNING,
        message=f"Synthesizing structured edits (attempt {current_retry})...",
    )

    result = generate_patch(state)
    diff = result.get("patch", "")
    error = result.get("patch_generation_error")

    previous_patch = state.get("patch", "")
    if not error and current_retry > 1 and diff and diff.strip() == (previous_patch or "").strip():
        error = "Patch synthesis stagnated: model generated identical patch to previous attempt."

    output: dict = {
        "patch": diff,
        "patch_generation_error": error,
        "retry_count": current_retry,
    }

    if error:
        output["retry_trace"] = add_retry_trace(
            state,
            stage="patch_generation",
            error=error,
        )
        output["execution_trace"] = add_execution_event(
            state,
            node=NODE_PATCH_GENERATOR,
            status=STATUS_FAILED,
            message=f"Patch generation failed on attempt {current_retry}: {error}",
            details={"error": error, "retry_count": current_retry},
        )
    else:
        changed = [
            line[6:].strip()
            for line in diff.splitlines()
            if line.startswith("+++ b/")
        ]
        output["execution_trace"] = add_execution_event(
            state,
            node=NODE_PATCH_GENERATOR,
            status=STATUS_SUCCESS,
            message=f"Successfully synthesized deterministic patch across {len(changed)} file(s) on attempt {current_retry}.",
            details={"changed_files": changed, "retry_count": current_retry},
        )

    return output
