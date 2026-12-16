"""What will actually run for each enabled application: enabled metrics with effective thresholds.

Shared by `ai-eval resolve` (so Playwright knows which goldens can be scored) and by the metric
factory, so both agree on thresholds and kinds.
"""

from __future__ import annotations

from typing import Literal

from ai_eval.config.base import StrictModel
from ai_eval.config.models import ApplicationBase, EvalConfig
from ai_eval.metrics.catalog import CATALOG, AppType, MetricKind, TCField, geval_requires

PlannedKind = Literal["single_turn", "multi_turn"]


class PlannedMetric(StrictModel):
    key: str
    deepeval_class: str
    kind: PlannedKind
    threshold: float
    uses_judge: bool
    custom: bool
    requires: list[TCField]


class ApplicationPlan(StrictModel):
    metrics: list[PlannedMetric]

    def for_kind(self, kind: PlannedKind) -> list[PlannedMetric]:
        return [metric for metric in self.metrics if metric.kind == kind]


class RunPlan(StrictModel):
    agentic: ApplicationPlan | None = None
    rag: ApplicationPlan | None = None
    chatbot: ApplicationPlan | None = None

    def get(self, app: AppType) -> ApplicationPlan | None:
        result: ApplicationPlan | None = getattr(self, app)
        return result


def _requires(fields: frozenset[TCField], *, multi: bool) -> list[TCField]:
    return sorted(fields | {TCField.TURNS} if multi else fields)


def application_plan(cfg: ApplicationBase) -> ApplicationPlan:
    """Enabled built-in metrics (catalog order) then enabled custom metrics, with effective thresholds.

    Trace metrics never appear: validation rejects them while trace capture is not available.
    """
    metrics: list[PlannedMetric] = []
    for key, toggle in cfg.metrics.toggles().items():
        spec = CATALOG[key]
        if not toggle.enabled or spec.kind is MetricKind.TRACE:
            continue
        metrics.append(
            PlannedMetric(
                key=key,
                deepeval_class=spec.class_name,
                kind="multi_turn" if spec.kind is MetricKind.MULTI_TURN else "single_turn",
                threshold=spec.default_threshold if toggle.threshold is None else toggle.threshold,
                uses_judge=spec.uses_judge,
                custom=False,
                requires=_requires(spec.requires, multi=spec.kind is MetricKind.MULTI_TURN),
            )
        )
    for custom in cfg.custom_metrics:
        if not custom.enabled:
            continue
        multi = custom.type == "conversational_g_eval"
        metrics.append(
            PlannedMetric(
                key=custom.name,
                deepeval_class="ConversationalGEval" if multi else "GEval",
                kind="multi_turn" if multi else "single_turn",
                threshold=custom.threshold,
                uses_judge=True,
                custom=True,
                requires=sorted(geval_requires(list(custom.evaluation_params), multi_turn=multi)),
            )
        )
    return ApplicationPlan(metrics=metrics)


def run_plan(config: EvalConfig) -> RunPlan:
    """Plans for the enabled applications only; disabled ones stay `None`."""
    return RunPlan(**{app: application_plan(cfg) for app, cfg in config.enabled_applications().items()})
