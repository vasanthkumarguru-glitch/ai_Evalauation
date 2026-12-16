"""Offline re-scoring of captured answers (`ai-eval evaluate --captures <dir>`).

No application is called: every capture line holds what the application produced. Test cases are
scored with `deepeval.evaluate()` (one call per application and case kind), which gives DeepEval's own
caching, HTML report and, if you ran `deepeval login`, a test run on Confident AI. Results use the same
format and the same skip/error rules as the inline service, and land in:

    <output>/results.json   one EvaluateResponse per capture (plus its interface and project)
    <output>/summary.md     pass rate and mean/min score per application x metric
    <output>/html/          DeepEval's HTML reports
"""

from __future__ import annotations

import asyncio
import json
from collections import defaultdict
from collections.abc import Iterable, Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from deepeval.evaluate import AsyncConfig, CacheConfig, DisplayConfig, ErrorConfig, evaluate
from pydantic import ValidationError

from ai_eval.config.loader import LoadedConfig
from ai_eval.contract import CaptureRecord, ConversationCase, EvaluateResponse, MetricResult
from ai_eval.engine import Engine
from ai_eval.metrics.catalog import AppType
from ai_eval.metrics.factory import create_metric
from ai_eval.plan import PlannedKind, PlannedMetric
from ai_eval.test_cases import (
    AnyTestCase,
    Applicability,
    CaseMismatchError,
    applicability,
    build_test_case,
)


class CaptureError(ValueError):
    """A capture file cannot be read; the message lists every bad line."""


def capture_files(location: Path) -> list[Path]:
    if location.is_file():
        return [location]
    files = sorted(location.rglob("*.jsonl"))
    if not files:
        raise CaptureError(f"no *.jsonl capture files under {location}")
    return files


def read_captures(files: Iterable[Path]) -> list[CaptureRecord]:
    records: list[CaptureRecord] = []
    problems: list[str] = []
    for path in files:
        for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
            if not line.strip():
                continue
            try:
                records.append(CaptureRecord.model_validate_json(line))
            except ValidationError as exc:
                first = exc.errors()[0]
                location = ".".join(str(part) for part in first["loc"])
                problems.append(f"{path}:{number}: {location}: {first['msg']}")
    if problems:
        raise CaptureError("invalid capture lines:\n  " + "\n  ".join(problems))
    return records


@dataclass
class ScoredCapture:
    index: int  # position in the capture files, so reports keep the capture order
    record: CaptureRecord
    response: EvaluateResponse


@dataclass
class BatchOutcome:
    scored: list[ScoredCapture] = field(default_factory=list)
    # Stale captures: the application is now disabled, or the golden was removed or changed kind.
    not_scored: list[str] = field(default_factory=list)

    @property
    def passed(self) -> bool:
        return all(item.response.passed for item in self.scored)


@dataclass
class _Item:
    index: int
    record: CaptureRecord
    test_case: AnyTestCase
    verdicts: dict[str, Applicability]


def _kind(record: CaptureRecord) -> PlannedKind:
    return "multi_turn" if isinstance(record.request.case, ConversationCase) else "single_turn"


def _case_name(item: _Item, attempt: int) -> str:
    request = item.record.request
    return f"{request.golden_id} [{item.record.interface}] #{item.index}.{attempt}"


def _metric_result(
    planned: PlannedMetric, verdict: Applicability, measured: Sequence[Any], judge: str | None
) -> MetricResult:
    """Combines DeepEval's MetricData for every repeat of one capture into one MetricResult."""
    common: dict[str, Any] = {
        "metric": planned.key,
        "deepeval_class": planned.deepeval_class,
        "kind": planned.kind,
        "custom": planned.custom,
        "threshold": planned.threshold,
        "duration_ms": 0,
        "judge": judge if planned.uses_judge else None,
        "cached": False,
    }
    empty: dict[str, Any] = {"score": None, "scores": [], "evaluation_cost": None}
    if verdict.status == "skip":
        return MetricResult(
            status="skipped", success=None, reason=verdict.reason, error=None, **common, **empty
        )
    if verdict.status == "error":
        return MetricResult(
            status="error", success=False, reason=None, error=verdict.reason, **common, **empty
        )
    if not measured or any(data is None for data in measured):
        error = "DeepEval did not score this answer (a required field, e.g. actual_output, is empty)"
        return MetricResult(status="error", success=False, reason=None, error=error, **common, **empty)
    errors = [data.error for data in measured if data.error]
    if errors:
        return MetricResult(status="error", success=False, reason=None, error=errors[0], **common, **empty)
    scores = [float(data.score) for data in measured if data.score is not None]
    success = all(bool(data.success) for data in measured)
    costs = [data.evaluation_cost for data in measured if data.evaluation_cost is not None]
    failing = next((data for data in measured if not data.success), measured[-1])
    return MetricResult(
        status="passed" if success else "failed",
        success=success,
        reason=failing.reason,
        error=None,
        score=sum(scores) / len(scores) if scores else None,
        scores=scores,
        evaluation_cost=sum(costs) if costs else None,
        **common,
    )


@contextmanager
def deepeval_event_loop() -> Iterator[None]:
    """Gives DeepEval's synchronous entry points (`evaluate`, `assert_test`) an event loop we own.

    They run on the current event loop and, when there is none, create one that is never closed (Python
    also warns). The Runner makes its loop current for the block, then cancels leftover tasks and closes it.
    """
    with asyncio.Runner() as runner:
        runner.get_loop()
        yield


def _display(output: Path, *, html: bool) -> DisplayConfig:
    if not html:
        return DisplayConfig(show_indicator=False, print_results=False)
    # DeepEval writes its HTML report only while printing results, so both go together.
    return DisplayConfig(
        show_indicator=False, print_results=True, file_type="html", file_output_dir=str(output / "html")
    )


def _evaluate_group(
    engine: Engine,
    app: AppType,
    kind: PlannedKind,
    items: list[_Item],
    *,
    output: Path,
    html: bool,
) -> list[ScoredCapture]:
    plan = engine.plan.get(app)
    planned_metrics = plan.for_kind(kind) if plan else []
    app_cfg = engine.application(app)
    execution = engine.loaded.config.execution
    repeat = execution.repeat
    judge = engine.health().judge

    measured: dict[tuple[int, str], list[Any]] = defaultdict(list)
    to_run = [p for p in planned_metrics if any(i.verdicts[p.key].status == "run" for i in items)]
    if to_run:
        ctx = engine.context()
        # One kind per group, so DeepEval gets all single-turn or all conversational metrics.
        metrics: list[Any] = [create_metric(planned, app_cfg, ctx) for planned in to_run]
        key_by_name = {metric.__name__: planned.key for metric, planned in zip(metrics, to_run, strict=True)}
        test_cases: list[Any] = []
        for item in items:
            for attempt in range(repeat):
                test_case = item.test_case.model_copy(update={"name": _case_name(item, attempt)})
                test_cases.append(test_case)
        result = evaluate(
            test_cases=test_cases,
            metrics=metrics,
            identifier=f"{app} {kind.replace('_', '-')}",
            async_config=AsyncConfig(max_concurrent=execution.max_concurrent_metrics),
            # Repeats must be independent judgments, so the cache is only used for single measurements.
            cache_config=CacheConfig(use_cache=execution.cache and repeat == 1, write_cache=execution.cache),
            error_config=ErrorConfig(ignore_errors=True, skip_on_missing_params=True),
            display_config=_display(output, html=html),
        )
        by_name = {test_result.name: test_result for test_result in result.test_results}
        for item in items:
            for attempt in range(repeat):
                test_result = by_name.get(_case_name(item, attempt))
                data = {d.name: d for d in (test_result.metrics_data or [])} if test_result else {}
                for name, key in key_by_name.items():
                    measured[(item.index, key)].append(data.get(name))

    scored: list[ScoredCapture] = []
    for item in items:
        results = [
            _metric_result(
                planned, item.verdicts[planned.key], measured.get((item.index, planned.key), []), judge
            )
            for planned in planned_metrics
        ]
        request = item.record.request
        response = EvaluateResponse(
            application=app,
            golden_id=request.golden_id,
            run_id=request.run_id,
            passed=all(r.status in {"passed", "skipped"} for r in results),
            results=results,
        )
        scored.append(ScoredCapture(index=item.index, record=item.record, response=response))
    return scored


def run_batch(
    loaded: LoadedConfig,
    records: Sequence[CaptureRecord],
    *,
    output: Path,
    applications: Sequence[AppType] | None = None,
    html: bool = True,
    engine: Engine | None = None,
) -> BatchOutcome:
    engine = engine or Engine(loaded)
    outcome = BatchOutcome()
    groups: dict[tuple[AppType, PlannedKind], list[_Item]] = defaultdict(list)
    for index, record in enumerate(records):
        request = record.request
        if applications and request.application not in applications:
            continue
        try:
            golden = engine.golden(request.application, request.golden_id)
            test_case = build_test_case(golden, request.case)
        except (LookupError, CaseMismatchError) as exc:
            outcome.not_scored.append(f"{request.application}/{request.golden_id}: {exc}")
            continue
        kind = _kind(record)
        plan = engine.plan.get(request.application)
        verdicts = {
            planned.key: applicability(planned, golden, request.case)
            for planned in (plan.for_kind(kind) if plan else [])
        }
        groups[(request.application, kind)].append(_Item(index, record, test_case, verdicts))

    with deepeval_event_loop():
        for (app, kind), items in groups.items():
            outcome.scored.extend(_evaluate_group(engine, app, kind, items, output=output, html=html))
    outcome.scored.sort(key=lambda item: item.index)
    write_reports(outcome, output)
    return outcome


# ── Reports ──────────────────────────────────────────────────────────────────────────────────────


def write_reports(outcome: BatchOutcome, output: Path) -> None:
    output.mkdir(parents=True, exist_ok=True)
    payload = [
        {
            "interface": item.record.interface,
            "project": item.record.project,
            "captured_at": item.record.captured_at,
            **item.response.model_dump(mode="json"),
        }
        for item in outcome.scored
    ]
    (output / "results.json").write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")
    (output / "summary.md").write_text(summary_markdown(outcome), encoding="utf-8")


def summary_markdown(outcome: BatchOutcome) -> str:
    rows: dict[tuple[str, str], list[MetricResult]] = defaultdict(list)
    for item in outcome.scored:
        for result in item.response.results:
            rows[(item.response.application, result.metric)].append(result)
    total = len(outcome.scored)
    passed = sum(item.response.passed for item in outcome.scored)
    lines = [
        "# DeepEval batch results",
        "",
        f"**{passed}/{total} captured answers passed every enabled metric.**",
        "",
        "| Application | Metric | Passed | Failed | Errors | Skipped | Mean score | Min score |",
        "|---|---|---:|---:|---:|---:|---:|---:|",
    ]
    for (app, metric), results in sorted(rows.items()):
        counts = {
            status: sum(r.status == status for r in results) for status in ("passed", "failed", "error")
        }
        skipped = sum(r.status == "skipped" for r in results)
        scores = [r.score for r in results if r.score is not None]
        mean = f"{sum(scores) / len(scores):.2f}" if scores else "-"
        low = f"{min(scores):.2f}" if scores else "-"
        lines.append(
            f"| {app} | {metric} | {counts['passed']} | {counts['failed']} | {counts['error']} | {skipped} "
            f"| {mean} | {low} |"
        )
    if outcome.not_scored:
        lines += ["", "Not scored (application disabled, or golden removed or changed):", ""]
        lines += [f"- {entry}" for entry in outcome.not_scored]
    return "\n".join(lines) + "\n"
