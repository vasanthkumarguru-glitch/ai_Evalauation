"""Scores one captured answer with the enabled metrics of its application.

* Only enabled applications are served and only enabled metrics are built (level 1 and level 2 flags).
* Metrics of one request run concurrently, capped across all requests by `max_concurrent_metrics`.
* Every metric is measured `repeat` times with a fresh object; it passes only if every measurement
  passes (DeepEval's own `success`), and the reported score is the mean.
* One metric failing to run (judge timeout, bad output) is reported as `error` without affecting the
  others.
* With `execution.cache`, identical LLM judgments are reused from `reports/.cache/judgments`.
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

from deepeval.models import DeepEvalBaseLLM

from ai_eval import __version__
from ai_eval.config.loader import LoadedConfig
from ai_eval.config.models import ApplicationBase, JudgeConfig
from ai_eval.config.semantics import uses_judge
from ai_eval.contract import (
    ConversationCase,
    EvaluateRequest,
    EvaluateResponse,
    HealthResponse,
    MetricResult,
)
from ai_eval.datasets import Golden
from ai_eval.judges import build_judge, judge_name
from ai_eval.metrics.catalog import AppType
from ai_eval.metrics.factory import FactoryContext, create_metric, measure
from ai_eval.plan import PlannedKind, PlannedMetric, run_plan
from ai_eval.test_cases import AnyTestCase, applicability, build_test_case

CACHE_DIR = Path("reports") / ".cache" / "judgments"
JudgeFactory = Callable[[JudgeConfig], DeepEvalBaseLLM]


class ApplicationDisabledError(LookupError):
    """The request names an application whose level-1 flag is off."""


class GoldenNotFoundError(LookupError):
    """The request names a golden that is not in the application's dataset."""


@dataclass
class _Measurement:
    score: float | None
    success: bool
    reason: str | None
    cost: float | None
    cached: bool


class JudgmentCache:
    """A content-addressed store of LLM judgments (one small JSON file each)."""

    def __init__(self, directory: Path) -> None:
        self.directory = directory

    @staticmethod
    def key(payload: Mapping[str, Any]) -> str:
        canonical = json.dumps(payload, sort_keys=True, ensure_ascii=False, default=str)
        return hashlib.sha256(canonical.encode()).hexdigest()

    def _path(self, key: str) -> Path:
        return self.directory / key[:2] / f"{key}.json"

    def get(self, key: str) -> dict[str, Any] | None:
        path = self._path(key)
        if not path.is_file():
            return None
        try:
            data: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return None
        return data

    def put(self, key: str, value: Mapping[str, Any]) -> None:
        path = self._path(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(value), encoding="utf-8")
        tmp.replace(path)


@dataclass
class Engine:
    loaded: LoadedConfig
    judge_factory: JudgeFactory = field(default=build_judge)
    cache_dir: Path | None = None  # default: <repo>/reports/.cache/judgments
    _judge: DeepEvalBaseLLM | None = field(default=None, init=False)
    _semaphore: asyncio.Semaphore = field(init=False)
    _cache: JudgmentCache | None = field(init=False)
    _goldens: dict[AppType, dict[str, Golden]] = field(init=False)

    def __post_init__(self) -> None:
        execution = self.loaded.config.execution
        self._semaphore = asyncio.Semaphore(execution.max_concurrent_metrics)
        cache_dir = self.cache_dir or self.loaded.root / CACHE_DIR
        self._cache = JudgmentCache(cache_dir) if execution.cache else None
        self._goldens = {
            app: {golden.id: golden for golden in dataset.goldens}
            for app, dataset in self.loaded.datasets.items()
        }
        self.plan = run_plan(self.loaded.config)

    # ── Judge ────────────────────────────────────────────────────────────────────────────────────

    @property
    def needs_judge(self) -> bool:
        return uses_judge(self.loaded.config)

    @property
    def judge(self) -> DeepEvalBaseLLM | None:
        """Created on first use, and only when an LLM-judged metric is enabled."""
        if self._judge is None and self.needs_judge:
            self._judge = self.judge_factory(self.loaded.config.judge)
        return self._judge

    def context(self) -> FactoryContext:
        execution = self.loaded.config.execution
        return FactoryContext(
            judge=self.judge, include_reason=execution.include_reason, strict_mode=execution.strict_mode
        )

    def health(self) -> HealthResponse:
        config = self.loaded.config
        return HealthResponse(
            status="ok",
            version=__version__,
            config_path=str(self.loaded.path),
            applications=list(config.enabled_applications()),
            judge=f"{config.judge.provider}:{config.judge.model}" if self.needs_judge else None,
            mode=config.execution.mode,
        )

    # ── Lookup ───────────────────────────────────────────────────────────────────────────────────

    def application(self, app: AppType) -> ApplicationBase:
        cfg = self.loaded.config.application(app)
        if cfg is None or not cfg.enabled:
            raise ApplicationDisabledError(
                f"application '{app}' is disabled in {self.loaded.path.name}; enable it (level-1 flag) "
                "to evaluate it"
            )
        return cfg

    def golden(self, app: AppType, golden_id: str) -> Golden:
        try:
            return self._goldens[app][golden_id]
        except KeyError:
            dataset = self.application(app).dataset
            raise GoldenNotFoundError(f"golden '{golden_id}' is not in {dataset}") from None

    # ── Scoring ──────────────────────────────────────────────────────────────────────────────────

    async def evaluate(self, request: EvaluateRequest) -> EvaluateResponse:
        app_cfg = self.application(request.application)
        golden = self.golden(request.application, request.golden_id)
        test_case = build_test_case(golden, request.case)
        plan = self.plan.get(request.application)
        kind: PlannedKind = "multi_turn" if isinstance(request.case, ConversationCase) else "single_turn"
        # Single-turn metrics score single-turn goldens, multi-turn metrics score conversations.
        planned_metrics = plan.for_kind(kind) if plan else []

        async def one(planned: PlannedMetric) -> MetricResult:
            verdict = applicability(planned, golden, request.case)
            if verdict.status == "skip":
                return _not_run(planned, "skipped", verdict.reason)
            if verdict.status == "error":
                return _not_run(planned, "error", verdict.reason)
            return await self._score(planned, app_cfg, test_case)

        results = await asyncio.gather(*(one(planned) for planned in planned_metrics))
        return EvaluateResponse(
            application=request.application,
            golden_id=request.golden_id,
            run_id=request.run_id,
            passed=all(result.status in {"passed", "skipped"} for result in results),
            results=list(results),
        )

    async def _score(
        self, planned: PlannedMetric, app_cfg: ApplicationBase, test_case: AnyTestCase
    ) -> MetricResult:
        started = time.perf_counter()
        measurements: list[_Measurement] = []
        try:
            ctx = self.context()
            measurements = [
                await self._measure(planned, app_cfg, test_case, ctx, attempt)
                for attempt in range(self.loaded.config.execution.repeat)
            ]
        except Exception as exc:  # one metric's failure never stops the others
            return _not_run(
                planned,
                "error",
                f"{type(exc).__name__}: {exc}",
                duration_ms=_elapsed_ms(started),
                judge=self._judge_label(planned),
            )
        scores = [m.score for m in measurements if m.score is not None]
        success = all(m.success for m in measurements)
        costs = [m.cost for m in measurements if m.cost is not None]
        return MetricResult(
            metric=planned.key,
            deepeval_class=planned.deepeval_class,
            kind=planned.kind,
            custom=planned.custom,
            status="passed" if success else "failed",
            score=sum(scores) / len(scores) if scores else None,
            scores=scores,
            threshold=planned.threshold,
            success=success,
            reason=next((m.reason for m in measurements if not m.success), measurements[-1].reason),
            error=None,
            evaluation_cost=sum(costs) if costs else None,
            duration_ms=_elapsed_ms(started),
            judge=self._judge_label(planned),
            cached=all(m.cached for m in measurements),
        )

    def _judge_label(self, planned: PlannedMetric) -> str | None:
        return judge_name(self._judge) if planned.uses_judge else None

    def _cache_key(
        self, planned: PlannedMetric, app_cfg: ApplicationBase, test_case: AnyTestCase, attempt: int
    ) -> str:
        toggles = app_cfg.metrics.toggles()
        params = toggles[planned.key].params if planned.key in toggles else None
        custom = next((m for m in app_cfg.custom_metrics if m.name == planned.key), None)
        execution = self.loaded.config.execution
        return JudgmentCache.key(
            {
                "engine": __version__,
                "metric": planned.model_dump(mode="json"),
                "params": params.model_dump(mode="json") if params else None,
                "custom": custom.model_dump(mode="json") if custom else None,
                "judge": self.loaded.config.judge.model_dump(mode="json"),
                "include_reason": execution.include_reason,
                "strict_mode": execution.strict_mode,
                "case": test_case.model_dump(mode="json", exclude_none=True),
                "attempt": attempt,
            }
        )

    async def _measure(
        self,
        planned: PlannedMetric,
        app_cfg: ApplicationBase,
        test_case: AnyTestCase,
        ctx: FactoryContext,
        attempt: int,
    ) -> _Measurement:
        key = None
        if self._cache is not None and planned.uses_judge:
            key = self._cache_key(planned, app_cfg, test_case, attempt)
            hit = self._cache.get(key)
            if hit is not None:
                return _Measurement(hit["score"], hit["success"], hit["reason"], None, cached=True)

        metric = create_metric(planned, app_cfg, ctx)
        async with self._semaphore:
            await measure(metric, test_case)
        if metric.error:
            raise RuntimeError(metric.error)
        success = metric.success if metric.success is not None else metric.is_successful()
        measurement = _Measurement(
            score=None if metric.score is None else float(metric.score),
            success=bool(success),
            reason=metric.reason,
            cost=metric.evaluation_cost,
            cached=False,
        )
        if key is not None and self._cache is not None:
            self._cache.put(
                key,
                {"score": measurement.score, "success": measurement.success, "reason": measurement.reason},
            )
        return measurement


def _elapsed_ms(started: float) -> int:
    return round((time.perf_counter() - started) * 1000)


def _not_run(
    planned: PlannedMetric,
    status: Literal["skipped", "error"],
    reason: str | None,
    *,
    duration_ms: int = 0,
    judge: str | None = None,
) -> MetricResult:
    is_error = status == "error"
    return MetricResult(
        metric=planned.key,
        deepeval_class=planned.deepeval_class,
        kind=planned.kind,
        custom=planned.custom,
        status=status,
        score=None,
        scores=[],
        threshold=planned.threshold,
        success=False if is_error else None,
        reason=None if is_error else reason,
        error=reason if is_error else None,
        evaluation_cost=None,
        duration_ms=duration_ms,
        judge=judge,
        cached=False,
    )
