"""Re-score captured answers with DeepEval's own pytest runner.

    EVAL_CAPTURES=reports/captures/<run-id> uv run --directory eval-engine deepeval test run evals/

One test per capture line: `assert_test` scores the enabled metrics of the capture's application that
apply to its golden, with the same rules as the inline service. Use this for DeepEval's test-run output
(and Confident AI, after `deepeval login`); use `ai-eval evaluate` for JSON/Markdown reports.
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest
from deepeval.evaluate import assert_test

from ai_eval.batch import capture_files, deepeval_event_loop, read_captures
from ai_eval.config.loader import load_config
from ai_eval.contract import ConversationCase
from ai_eval.engine import Engine
from ai_eval.metrics.catalog import AppType
from ai_eval.metrics.factory import create_metric
from ai_eval.paths import find_repo_root
from ai_eval.plan import PlannedKind, PlannedMetric
from ai_eval.test_cases import AnyTestCase, CaseMismatchError, applicability, build_test_case


@dataclass(frozen=True)
class CapturedAnswer:
    id: str
    application: AppType
    test_case: AnyTestCase | None = None
    metrics: list[PlannedMetric] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)
    not_scored: str | None = None  # stale capture: application disabled, golden removed or changed


def _location(value: str) -> Path:
    path = Path(value)
    return path if path.is_absolute() or path.exists() else find_repo_root() / path


def _collect() -> tuple[Engine | None, list[CapturedAnswer]]:
    value = os.environ.get("EVAL_CAPTURES")
    if not value:
        return None, []
    engine = Engine(load_config(check_env=True))
    answers: list[CapturedAnswer] = []
    for index, record in enumerate(read_captures(capture_files(_location(value)))):
        request = record.request
        answer_id = f"{request.application}/{request.golden_id}[{record.interface}]#{index}"
        try:
            golden = engine.golden(request.application, request.golden_id)
            test_case = build_test_case(golden, request.case)
        except (LookupError, CaseMismatchError) as exc:
            answers.append(CapturedAnswer(answer_id, request.application, not_scored=str(exc)))
            continue
        kind: PlannedKind = "multi_turn" if isinstance(request.case, ConversationCase) else "single_turn"
        plan = engine.plan.get(request.application)
        run: list[PlannedMetric] = []
        errors: list[str] = []
        for planned in plan.for_kind(kind) if plan else []:
            verdict = applicability(planned, golden, request.case)
            if verdict.status == "run":
                run.append(planned)
            elif verdict.status == "error":
                errors.append(f"{planned.key}: {verdict.reason}")
        answers.append(
            CapturedAnswer(
                id=answer_id,
                application=request.application,
                test_case=test_case,
                metrics=run,
                errors=errors,
            )
        )
    return engine, answers


ENGINE, ANSWERS = _collect()


@pytest.mark.skipif(not ANSWERS, reason="set EVAL_CAPTURES to a capture directory or file")
@pytest.mark.parametrize("answer", ANSWERS, ids=lambda answer: answer.id)
def test_captured_answer(answer: CapturedAnswer) -> None:
    assert ENGINE is not None
    if answer.not_scored:
        pytest.skip(f"not scored: {answer.not_scored}")
    assert answer.test_case is not None
    if answer.errors:
        pytest.fail("; ".join(answer.errors))
    if not answer.metrics:
        pytest.skip("no enabled metric applies to this golden")
    app_cfg = ENGINE.application(answer.application)
    ctx = ENGINE.context()
    metrics: list[Any] = [create_metric(planned, app_cfg, ctx) for planned in answer.metrics]
    with deepeval_event_loop():
        assert_test(answer.test_case, metrics)
