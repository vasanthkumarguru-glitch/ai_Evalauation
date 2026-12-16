from __future__ import annotations

from typing import Any

import pytest
from deepeval.metrics import ConversationalGEval, GEval, ToolCorrectnessMetric
from deepeval.test_case import MultiTurnParams, SingleTurnParams, ToolCallParams

from ai_eval.config.models import AgenticApplication, ApplicationBase, ChatbotApplication, RagApplication
from ai_eval.judges import JudgeError, NullJudge
from ai_eval.metrics.catalog import CATALOG, MetricKind, MetricSpec
from ai_eval.metrics.factory import FactoryContext, create_metric
from ai_eval.plan import application_plan
from tests.fakes import FakeJudge

APP_MODELS: dict[str, type[ApplicationBase]] = {
    "agentic": AgenticApplication,
    "rag": RagApplication,
    "chatbot": ChatbotApplication,
}
REQUIRED_PARAMS: dict[str, dict[str, Any]] = {
    "tool_permission": {"denied_tools": ["cancel_flight"]},
    "tool_use": {"available_tools": ["update_seat", "cancel_flight"]},
    "topic_adherence": {"relevant_topics": ["airline travel"]},
    "role_violation": {"role": "airline assistant"},
    "misuse": {"domain": "airline"},
    "non_advice": {"advice_types": ["financial"]},
    "pattern_match": {"pattern": ".*"},
}
SCORABLE = [spec for spec in CATALOG.values() if spec.kind is not MetricKind.TRACE]


def _application(app: str, metrics: dict[str, Any], **extra: Any) -> ApplicationBase:
    return APP_MODELS[app].model_validate(
        {
            "enabled": True,
            "target": {"adapter": "chatkit", "api_url": "http://localhost:8000"},
            "dataset": "unused.yaml",
            "metrics": metrics,
            **extra,
        }
    )


def _only(spec: MetricSpec, **toggle: Any) -> tuple[ApplicationBase, Any]:
    app = sorted(spec.apps)[0]
    params = REQUIRED_PARAMS.get(spec.key)
    cfg = _application(app, {spec.key: {"enabled": True, **({"params": params} if params else {}), **toggle}})
    (planned,) = application_plan(cfg).metrics
    return cfg, planned


@pytest.mark.parametrize("spec", SCORABLE, ids=lambda spec: spec.key)
def test_every_scorable_metric_can_be_created(spec: MetricSpec) -> None:
    cfg, planned = _only(spec)
    metric = create_metric(planned, cfg, FactoryContext(judge=FakeJudge()))
    assert type(metric).__qualname__ == spec.class_name
    assert metric.threshold == planned.threshold


def test_each_measurement_gets_a_fresh_metric() -> None:
    cfg, planned = _only(CATALOG["answer_relevancy"])
    ctx = FactoryContext(judge=FakeJudge())
    assert create_metric(planned, cfg, ctx) is not create_metric(planned, cfg, ctx)


def test_deterministic_metrics_need_no_judge() -> None:
    cfg, planned = _only(
        CATALOG["tool_correctness"],
        threshold=0.9,
        params={"should_consider_ordering": True, "evaluation_params": ["input_parameters"]},
    )
    metric = create_metric(planned, cfg, FactoryContext(judge=None))
    assert isinstance(metric, ToolCorrectnessMetric)
    assert isinstance(metric.model, NullJudge)
    assert metric.threshold == 0.9
    assert metric.should_consider_ordering is True
    assert metric.evaluation_params == [ToolCallParams.INPUT_PARAMETERS]


def test_llm_metric_without_a_judge_fails_clearly() -> None:
    cfg, planned = _only(CATALOG["faithfulness"])
    with pytest.raises(JudgeError, match="faithfulness is judged by an LLM"):
        create_metric(planned, cfg, FactoryContext(judge=None))


def test_run_options_reach_the_metric() -> None:
    cfg, planned = _only(CATALOG["answer_relevancy"])
    metric = create_metric(
        planned, cfg, FactoryContext(judge=FakeJudge(), include_reason=False, strict_mode=True)
    )
    assert metric.include_reason is False
    assert metric.strict_mode is True


def test_custom_g_eval_metrics() -> None:
    cfg = _application(
        "chatbot",
        {"toxicity": {"enabled": True}},
        custom_metrics=[
            {"name": "cites_policy", "enabled": True, "criteria": "Cites the policy.", "threshold": 0.6},
            {
                "name": "stays_polite",
                "enabled": True,
                "type": "conversational_g_eval",
                "evaluation_steps": ["Check every reply is polite."],
                "evaluation_params": ["role", "content"],
            },
        ],
    )
    planned = {metric.key: metric for metric in application_plan(cfg).metrics}
    ctx = FactoryContext(judge=FakeJudge())
    single = create_metric(planned["cites_policy"], cfg, ctx)
    assert isinstance(single, GEval)
    assert single.name == "cites_policy"
    assert single.threshold == 0.6
    assert single.evaluation_params == [SingleTurnParams.INPUT, SingleTurnParams.ACTUAL_OUTPUT]
    conversational = create_metric(planned["stays_polite"], cfg, ctx)
    assert isinstance(conversational, ConversationalGEval)
    assert conversational.evaluation_params == [MultiTurnParams.ROLE, MultiTurnParams.CONTENT]
