"""The DeepEval-native suite (`deepeval test run evals/`), run in a subprocess on deterministic metrics.

A subprocess keeps DeepEval's global test-run state and its `.deepeval/` folder out of this test session.
"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from pathlib import Path
from typing import Any

from tests.conftest import REPO_ROOT
from tests.fakes import agentic_config, single_turn, update_seat

EVALS = REPO_ROOT / "eval-engine" / "evals" / "test_captured_answers.py"


def _captures(path: Path, *requests: dict[str, Any]) -> Path:
    lines = (
        json.dumps({"captured_at": "2026-12-16T10:00:00Z", "interface": "api", "request": request})
        for request in requests
    )
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return path


def _run_evals(cwd: Path, config: Path, captures: Path | None) -> subprocess.CompletedProcess[str]:
    env = {name: value for name, value in os.environ.items() if not name.startswith("EVAL_")}
    env |= {"EVAL_ROOT": str(REPO_ROOT), "EVAL_CONFIG": str(config)}
    if captures:
        env["EVAL_CAPTURES"] = str(captures)
    return subprocess.run(  # noqa: S603 - fixed argv: this interpreter running pytest
        [sys.executable, "-m", "pytest", str(EVALS), "-q", "-p", "no:cacheprovider"],
        cwd=cwd,
        env=env,
        capture_output=True,
        text=True,
        timeout=300,
        check=False,
    )


def _counts(output: str) -> dict[str, int]:
    return {word: int(number) for number, word in re.findall(r"(\d+) (passed|failed|skipped|error)", output)}


def test_without_captures_the_suite_is_skipped(tmp_path: Path) -> None:
    config = agentic_config(tmp_path, {"tool_correctness": {"enabled": True}}).path
    result = _run_evals(tmp_path, config, captures=None)
    assert result.returncode == 0, result.stdout + result.stderr
    assert _counts(result.stdout) == {"skipped": 1}
    assert "set EVAL_CAPTURES" in result.stdout


def test_each_capture_is_one_test(tmp_path: Path) -> None:
    metrics = {"tool_correctness": {"enabled": True}, "exact_match": {"enabled": True}}
    config = agentic_config(tmp_path, metrics).path
    captures = _captures(
        tmp_path / "run.jsonl",
        single_turn("seat-change", "Your seat is now 14C.", tools_called=[update_seat()]),
        single_turn("seat-change", "Done.", tools_called=[{"name": "cancel_flight"}]),
        single_turn("open-question", "Bags are allowed."),  # no enabled metric applies
        single_turn("removed-golden"),
        single_turn("two-turns"),  # the golden is a conversation
    )
    result = _run_evals(tmp_path, config, captures)
    output = result.stdout + result.stderr
    assert result.returncode == 1, output
    assert _counts(result.stdout) == {"failed": 1, "passed": 1, "skipped": 3}, output
    assert "FAILED" in output
    assert "seat-change[api]#1" in output
    assert "Tool Correctness" in output
    assert "not scored: golden 'removed-golden' is not in" in output
    assert "not scored: golden 'two-turns' is a conversation" in output
    assert "no enabled metric applies to this golden" in output
