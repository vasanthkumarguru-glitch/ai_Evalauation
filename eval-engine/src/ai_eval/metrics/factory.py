"""Creates fresh DeepEval metric objects.

DeepEval metrics keep per-measurement state (score, reason, verbose logs), so an object is never
shared between test cases or concurrent requests: every measurement gets a new one. Only enabled
metrics are ever built (a disabled level-2 flag costs nothing).
"""

from __future__ import annotations

import inspect
from dataclasses import dataclass
from typing import Any

import deepeval.metrics
from deepeval.metrics import BaseConversationalMetric, BaseMetric, ConversationalGEval, GEval
from deepeval.models import DeepEvalBaseLLM
from deepeval.test_case import (
    ConversationalTestCase,
    LLMTestCase,
    MultiTurnParams,
    SingleTurnParams,
    ToolCallParams,
)

from ai_eval.config.models import ApplicationBase, CustomMetric
from ai_eval.judges import JudgeError, NullJudge
from ai_eval.metrics.catalog import CATALOG, MetricSpec
from ai_eval.plan import PlannedMetric

AnyMetric = BaseMetric | BaseConversationalMetric

#: Params whose config values (strings) become DeepEval enum members.
_ENUM_PARAMS: dict[str, Any] = {"evaluation_params": ToolCallParams}


@dataclass(frozen=True)
class FactoryContext:
    """What every metric shares: the judge (None if no LLM-judged metric is enabled) and run options."""

    judge: DeepEvalBaseLLM | None
    include_reason: bool = True
    strict_mode: bool = False


def _accepted(cls: type) -> set[str]:
    return set(inspect.signature(cls).parameters)


def _judge_for(planned: PlannedMetric, ctx: FactoryContext) -> DeepEvalBaseLLM:
    if not planned.uses_judge:
        return NullJudge()
    if ctx.judge is None:
        raise JudgeError(f"{planned.key} is judged by an LLM, but no judge was configured")
    return ctx.judge


def _params(spec: MetricSpec, app_cfg: ApplicationBase) -> dict[str, Any]:
    toggle = app_cfg.metrics.toggles()[spec.key]
    if toggle.params is None:
        return {}
    params: dict[str, Any] = toggle.params.model_dump(exclude_none=True)
    for name, enum in _ENUM_PARAMS.items():
        if name in params:
            params[name] = [enum(value) for value in params[name]]
    return params


def _custom(planned: PlannedMetric, app_cfg: ApplicationBase, ctx: FactoryContext) -> AnyMetric:
    custom: CustomMetric = next(m for m in app_cfg.custom_metrics if m.name == planned.key)
    common: dict[str, Any] = {
        "name": custom.name,
        "criteria": custom.criteria,
        "evaluation_steps": custom.evaluation_steps,
        "model": _judge_for(planned, ctx),
        "threshold": planned.threshold,
        "async_mode": True,
        "strict_mode": ctx.strict_mode,
        "_include_g_eval_suffix": False,
    }
    if custom.type == "conversational_g_eval":
        turn_params = [MultiTurnParams(name) for name in custom.evaluation_params]
        return ConversationalGEval(evaluation_params=turn_params, **common)
    case_params = [SingleTurnParams(name) for name in custom.evaluation_params]
    return GEval(evaluation_params=case_params, **common)


async def measure(metric: AnyMetric, test_case: LLMTestCase | ConversationalTestCase) -> None:
    """`a_measure` with the pairing DeepEval expects (conversation metrics take conversations)."""
    mismatch = TypeError(f"{type(metric).__name__} cannot score a {type(test_case).__name__}")
    if isinstance(metric, BaseConversationalMetric):
        if not isinstance(test_case, ConversationalTestCase):
            raise mismatch
        await metric.a_measure(test_case, _show_indicator=False)
        return
    if not isinstance(test_case, LLMTestCase):
        raise mismatch
    await metric.a_measure(test_case, _show_indicator=False)


def create_metric(planned: PlannedMetric, app_cfg: ApplicationBase, ctx: FactoryContext) -> AnyMetric:
    """A new metric object for one measurement of `planned` within application `app_cfg`."""
    if planned.custom:
        return _custom(planned, app_cfg, ctx)
    spec = CATALOG[planned.key]
    cls = getattr(deepeval.metrics, spec.class_name)
    accepted = _accepted(cls)
    options: dict[str, Any] = {
        "threshold": planned.threshold,
        "include_reason": ctx.include_reason,
        "strict_mode": ctx.strict_mode,
        "async_mode": True,
        "verbose_mode": False,
    }
    kwargs = {name: value for name, value in options.items() if name in accepted}
    if "model" in accepted:
        kwargs["model"] = _judge_for(planned, ctx)
    kwargs.update(_params(spec, app_cfg))  # validated against the constructor by the catalog tests
    metric: AnyMetric = cls(**kwargs)
    return metric
