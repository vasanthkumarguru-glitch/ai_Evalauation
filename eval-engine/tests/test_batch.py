"""Offline re-scoring with `deepeval.evaluate()` (deterministic metrics, so no API key is needed)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from typer.testing import CliRunner

from ai_eval.batch import CaptureError, read_captures, run_batch
from ai_eval.cli import app
from tests.conftest import OFFLINE_CONFIG
from tests.fakes import agentic_config, single_turn, update_seat

METRICS = {"tool_correctness": {"enabled": True}, "exact_match": {"enabled": True}}


@pytest.fixture(autouse=True)
def _isolate_deepeval_files(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.chdir(tmp_path)  # DeepEval writes .deepeval/ to the working directory


def _record(request: dict[str, Any], interface: str = "api") -> dict[str, Any]:
    return {
        "captured_at": "2026-12-16T10:00:00Z",
        "interface": interface,
        "project": "agentic-api",
        "request": request,
    }


def _write(path: Path, *records: dict[str, Any]) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(json.dumps(record) for record in records) + "\n", encoding="utf-8")
    return path


def test_batch_scores_captures_and_writes_reports(tmp_path: Path) -> None:
    loaded = agentic_config(tmp_path, METRICS)
    captures = _write(
        tmp_path / "captures" / "run.jsonl",
        _record(single_turn("seat-change", "Your seat is now 14C.", tools_called=[update_seat()])),
        _record(single_turn("seat-change", "Done.", tools_called=[{"name": "cancel_flight"}]), "ui"),
        _record(single_turn("open-question", "Bags are allowed.")),
        _record(single_turn("removed-golden")),
        _record(single_turn("two-turns")),  # the golden is now a conversation
    )
    outcome = run_batch(loaded, read_captures([captures]), output=tmp_path / "out", html=False)

    assert [item.response.passed for item in outcome.scored] == [True, False, True]
    first, second, third = (
        {result.metric: result for result in item.response.results} for item in outcome.scored
    )
    assert (first["tool_correctness"].status, first["exact_match"].status) == ("passed", "passed")
    assert second["tool_correctness"].status == "failed"
    assert second["tool_correctness"].reason is not None
    assert "missing tools ['update_seat']" in second["tool_correctness"].reason
    assert third["tool_correctness"].status == "skipped"
    assert [entry.split(":")[0] for entry in outcome.not_scored] == [
        "agentic/removed-golden",
        "agentic/two-turns",
    ]
    assert "is a conversation; send a 'conversation' case" in outcome.not_scored[1]
    assert not outcome.passed

    results = json.loads((tmp_path / "out" / "results.json").read_text(encoding="utf-8"))
    assert [entry["interface"] for entry in results] == ["api", "ui", "api"]
    summary = (tmp_path / "out" / "summary.md").read_text(encoding="utf-8")
    assert "**2/3 captured answers passed every enabled metric.**" in summary
    assert "| agentic | tool_correctness | 1 | 1 | 0 | 1 | 0.50 | 0.00 |" in summary
    assert "- agentic/removed-golden: golden 'removed-golden' is not in" in summary


def test_bad_capture_lines_are_listed(tmp_path: Path) -> None:
    path = _write(tmp_path / "bad.jsonl", {"interface": "api"})
    with pytest.raises(CaptureError, match=r"bad\.jsonl:1: captured_at"):
        read_captures([path])


def test_cli_exit_codes(tmp_path: Path) -> None:
    runner = CliRunner()
    passing = _write(
        tmp_path / "pass" / "run.jsonl",
        _record(
            single_turn("seat-change-explicit", "ok", tools_called=[update_seat()])
            | {"application": "agentic"}
        ),
    )
    args = ["evaluate", str(OFFLINE_CONFIG), "--no-html", "--output", str(tmp_path / "report")]
    result = runner.invoke(app, [*args, "--captures", str(passing)])
    assert result.exit_code == 0, result.output
    assert "1/1 captured answers passed" in result.output

    failing = _write(
        tmp_path / "fail" / "run.jsonl",
        _record(single_turn("seat-change-explicit", "ok", tools_called=[]) | {"application": "agentic"}),
    )
    assert runner.invoke(app, [*args, "--captures", str(failing)]).exit_code == 1
    assert runner.invoke(app, [*args, "--captures", str(tmp_path / "empty")]).exit_code == 2
