import os
import sys
from pathlib import Path
from unittest.mock import MagicMock

import pytest

# Ensure agent root is on sys.path
AGENT_ROOT = Path(__file__).resolve().parent.parent
if str(AGENT_ROOT) not in sys.path:
    sys.path.insert(0, str(AGENT_ROOT))

from config import AgentSettings, validate_settings
from agents.utils.structured_edit import (
    SearchReplaceEdit,
    apply_structured_edits,
)
from agents.utils.docker_sandbox import (
    normalize_sandbox_command,
    run_in_docker_sandbox,
    select_sandbox_image,
)
from agents.nodes.test_runner import detect_test_command
from agents.planner_graph import route_after_tests, route_after_validation


def test_validate_settings_fails_when_agent_key_empty():
    cfg = AgentSettings(agent_api_key="", llm_provider="ollama")
    with pytest.raises(RuntimeError, match="AGENT_API_KEY"):
        validate_settings(cfg)


def test_validate_settings_fails_when_gemini_key_empty():
    from config import GeminiConfig
    cfg = AgentSettings(
        agent_api_key="test-key",
        llm_provider="gemini",
        gemini=GeminiConfig(api_key=""),
    )
    with pytest.raises(RuntimeError, match="GEMINI_API_KEY"):
        validate_settings(cfg)


def test_structured_edit_applies_unique_exact_match():
    original = "def add(a, b):\n    return a - b\n"
    edits = [
        SearchReplaceEdit(
            search="def add(a, b):\n    return a - b",
            replace="def add(a, b):\n    return a + b",
        )
    ]
    ok, updated, err = apply_structured_edits(original, edits, file_path="calc.py")
    assert ok is True
    assert err is None
    assert "return a + b" in updated


def test_structured_edit_rejects_ambiguous_match():
    original = "x = 1\ny = 2\nx = 1\n"
    edits = [SearchReplaceEdit(search="x = 1", replace="x = 42")]
    ok, updated, err = apply_structured_edits(original, edits, file_path="app.py")
    assert ok is False
    assert "matched 2 locations" in err
    assert updated == original


def test_structured_edit_rejects_missing_match():
    original = "def foo():\n    return 1\n"
    edits = [SearchReplaceEdit(search="def bar():\n    return 2", replace="def bar():\n    return 3")]
    ok, _, err = apply_structured_edits(original, edits, file_path="app.py")
    assert ok is False
    assert "could not be uniquely matched" in err


def test_structured_edit_rejects_python_syntax_error():
    original = "def foo():\n    return 1\n"
    edits = [SearchReplaceEdit(search="return 1", replace="return (")]
    ok, updated, err = apply_structured_edits(original, edits, file_path="app.py")
    assert ok is False
    assert "Python syntax error" in err
    assert updated == original


def test_docker_sandbox_runs_isolated_and_cleans_up(tmp_path):
    (tmp_path / "test_sample.py").write_text("def test_ok(): assert True\n", encoding="utf-8")

    fake_container = MagicMock()
    fake_container.wait.return_value = {"StatusCode": 0}
    fake_container.logs.side_effect = [b"1 passed in 0.05s", b""]

    fake_client = MagicMock()
    fake_client.containers.create.return_value = fake_container

    res = run_in_docker_sandbox(
        [sys.executable, "-m", "pytest", "-v"],
        str(tmp_path),
        docker_client=fake_client,
    )

    assert res["success"] is True
    assert res["return_code"] == 0
    assert "1 passed" in res["stdout"]

    create_kwargs = fake_client.containers.create.call_args.kwargs
    assert create_kwargs["network_disabled"] is True
    assert create_kwargs["environment"] == {}
    assert create_kwargs["cap_drop"] == ["ALL"]
    assert create_kwargs["security_opt"] == ["no-new-privileges:true"]
    assert create_kwargs["command"] == ["python", "-m", "pytest", "-v"]
    fake_container.put_archive.assert_called_once()
    fake_container.start.assert_called_once()
    fake_container.remove.assert_called_once_with(force=True)


def test_docker_sandbox_timeout_kills_and_removes_container(tmp_path):
    (tmp_path / "app.py").write_text("x = 1\n", encoding="utf-8")

    fake_container = MagicMock()
    fake_container.wait.side_effect = TimeoutError("timed out")
    fake_container.logs.return_value = b"partial output"

    fake_client = MagicMock()
    fake_client.containers.create.return_value = fake_container

    res = run_in_docker_sandbox(["python", "-m", "pytest"], str(tmp_path), docker_client=fake_client)

    assert res["success"] is False
    assert res["return_code"] is None
    assert "timed out in sandbox" in res["stderr"]
    fake_container.kill.assert_called_once()
    fake_container.remove.assert_called_once_with(force=True)


def test_sandbox_command_and_image_selection():
    assert normalize_sandbox_command([sys.executable, "-m", "pytest"]) == ["python", "-m", "pytest"]
    assert normalize_sandbox_command(["npm.cmd", "test"]) == ["npm", "test"]
    assert "node" in select_sandbox_image(["npm", "test"])
    assert "python" in select_sandbox_image(["python", "-m", "pytest"])


def test_detect_test_command_and_graph_routing(tmp_path):
    (tmp_path / "test_calc.py").write_text("def test_one(): pass\n", encoding="utf-8")
    cmd = detect_test_command(str(tmp_path), target_test_file="test_calc.py")
    assert cmd is not None
    assert cmd[-1] == "test_calc.py"

    assert route_after_validation({"validation_passed": True}) == "patch_applier"
    assert route_after_validation({"validation_passed": False, "retry_count": 3, "max_retries": 3}) == "__end__"
    assert route_after_tests({"tests_passed": True, "retry_count": 1}) == "pr_metadata_generator"
    assert route_after_tests({"tests_passed": True, "retry_count": 2}) == "acceptance_validator"


def test_agent_middleware_fails_closed_when_key_empty(monkeypatch):
    from fastapi.testclient import TestClient
    import main as agent_main

    monkeypatch.setattr(agent_main, "settings", AgentSettings(agent_api_key="", llm_provider="ollama"))
    client = TestClient(agent_main.app, raise_server_exceptions=False)

    assert client.get("/health").status_code == 200
    resp = client.post("/repo-info", json={"repo_url": "https://github.com/octocat/Hello-World"})
    assert resp.status_code == 401


def test_deterministic_patch_applier_handles_diff_without_trailing_newline(tmp_path):
    import subprocess
    from agents.nodes.patch_applier import apply_deterministic_patch

    subprocess.run(["git", "init"], cwd=tmp_path, check=True, capture_output=True)
    subprocess.run(["git", "config", "user.email", "test@example.com"], cwd=tmp_path, check=True, capture_output=True)
    subprocess.run(["git", "config", "user.name", "Tester"], cwd=tmp_path, check=True, capture_output=True)

    target = tmp_path / "calc.py"
    target.write_bytes(b"def add(a, b):\n    return a - b\n")
    subprocess.run(["git", "add", "calc.py"], cwd=tmp_path, check=True, capture_output=True)
    subprocess.run(["git", "commit", "-m", "init"], cwd=tmp_path, check=True, capture_output=True)

    target.write_bytes(b"def add(a, b):\n    return a + b\n")
    diff = subprocess.run(["git", "diff"], cwd=tmp_path, check=True, capture_output=True).stdout.decode("utf-8")
    subprocess.run(["git", "reset", "--hard", "HEAD"], cwd=tmp_path, check=True, capture_output=True)

    # Simulate stripped trailing newline from GitPython
    stripped_diff = diff.rstrip("\n")
    ok, msg = apply_deterministic_patch(str(tmp_path), stripped_diff)
    assert ok is True, msg
    assert "return a + b" in target.read_text(encoding="utf-8")


def test_llm_fallback_state_is_isolated_per_context():
    import contextvars
    from llm import llm_provider

    llm_provider.reset_fallback()
    assert llm_provider._fallback_active_var.get() is False

    def activate_in_isolated_ctx():
        llm_provider._activate_sticky_fallback()
        return llm_provider._fallback_active_var.get()

    ctx = contextvars.copy_context()
    assert ctx.run(activate_in_isolated_ctx) is True
    # Parent / sibling run context remains unaffected
    assert llm_provider._fallback_active_var.get() is False


def test_draft_pr_fallback_formats_clean_human_pr_without_ai_or_raw_json():
    from agents.nodes.draft_pr import generate_fallback_draft

    raw_test_json = '{"success":true,"stdout":"test_calculator.py::test_divide_by_zero PASSED\\n2 passed in 0.02s","return_code":0}'
    draft = generate_fallback_draft(
        issue_number=1,
        issue_title="Handle division by zero gracefully",
        changed_files=["calculator.py", "test_calculator.py"],
        patch="",
        human_feedback="Tell what has been changed and make sure not to mention AI in PR",
        test_summary=raw_test_json,
    )

    body_lower = draft["pr_body"].lower()
    for forbidden in ("osa", "agent", "ai", "automated", "human reviewer", '{"success"'):
        assert forbidden not in body_lower
    assert "2 passed in 0.02s" in draft["pr_body"]
    assert "Closes #1" in draft["pr_body"]




