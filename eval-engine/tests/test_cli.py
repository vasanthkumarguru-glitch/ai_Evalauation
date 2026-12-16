from __future__ import annotations

import json
from pathlib import Path

import pytest
from typer.testing import CliRunner

from ai_eval import __version__
from ai_eval.cli import app
from ai_eval.metrics.catalog import specs_for
from tests.conftest import FIXTURES, MAIN_CONFIG, OFFLINE_CONFIG

runner = CliRunner()


def test_version_command_prints_package_version() -> None:
    result = runner.invoke(app, ["version"])
    assert result.exit_code == 0
    assert result.stdout.strip() == __version__


def test_validate_reports_each_application() -> None:
    result = runner.invoke(app, ["validate", str(MAIN_CONFIG)])
    assert result.exit_code == 0, result.output
    assert "is valid" in result.output
    for line in ("agentic  on", "rag      on", "chatbot  on", "redteam  off"):
        assert line in result.output


def test_validate_says_when_no_judge_is_needed() -> None:
    result = runner.invoke(app, ["validate", str(OFFLINE_CONFIG)])
    assert result.exit_code == 0, result.output
    assert "not needed" in result.output


def test_validate_fails_with_exit_code_1() -> None:
    result = runner.invoke(app, ["validate", str(FIXTURES / "invalid" / "trace_metric_without_trace.yaml")])
    assert result.exit_code == 1
    assert "step_efficiency scores an agent trace" in result.output


def test_validate_check_env_requires_the_judge_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    result = runner.invoke(app, ["validate", "--check-env", str(MAIN_CONFIG)])
    assert result.exit_code == 1
    assert "OPENAI_API_KEY is not set" in result.output


def test_resolve_prints_config_plan_and_datasets(tmp_path: Path) -> None:
    out = tmp_path / "resolved.json"
    result = runner.invoke(app, ["resolve", str(MAIN_CONFIG), "--output", str(out)])
    assert result.exit_code == 0, result.output
    payload = json.loads(out.read_text(encoding="utf-8"))
    assert payload["schema_version"] == 1
    assert [m["key"] for m in payload["plan"]["agentic"]["metrics"]][:3] == [
        "task_completion",
        "tool_correctness",
        "argument_correctness",
    ]
    assert payload["datasets"]["rag"]["application"] == "rag"
    assert payload["config"]["applications"]["rag"]["metrics"]["hallucination"]["enabled"] is False


def test_list_metrics_json_for_one_application() -> None:
    result = runner.invoke(app, ["list-metrics", "--app", "rag", "--format", "json"])
    assert result.exit_code == 0, result.output
    keys = [entry["key"] for entry in json.loads(result.stdout)]
    assert keys == [spec.key for spec in specs_for("rag")]


def test_list_metrics_rejects_unknown_application() -> None:
    result = runner.invoke(app, ["list-metrics", "--app", "voicebot"])
    assert result.exit_code == 2


def test_generated_metrics_catalog_doc_is_current() -> None:
    result = runner.invoke(
        app, ["list-metrics", "--format", "markdown", "--output", "docs/metrics-catalog.md", "--check"]
    )
    assert result.exit_code == 0, "run `npm run docs:metrics` and commit docs/metrics-catalog.md"


def test_export_schema_check_passes_for_committed_schemas() -> None:
    result = runner.invoke(app, ["export-schema", "--check"])
    assert result.exit_code == 0, result.output
