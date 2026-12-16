"""The catalog is the single source of truth: keep it in sync with the config models and DeepEval."""

from __future__ import annotations

import inspect
from typing import get_args

import deepeval.metrics as deepeval_metrics
import pytest
from deepeval.metrics import BaseConversationalMetric, BaseMetric

from ai_eval.config.models import AgenticMetrics, ChatbotMetrics, MetricsBase, RagMetrics
from ai_eval.metrics.catalog import APP_TYPES, CATALOG, AppType, MetricKind, MetricSpec, specs_for

MODELS: dict[AppType, type[MetricsBase]] = {
    "agentic": AgenticMetrics,
    "rag": RagMetrics,
    "chatbot": ChatbotMetrics,
}
SPECS = list(CATALOG.values())


@pytest.mark.parametrize("app", APP_TYPES)
def test_config_fields_match_the_catalog(app: AppType) -> None:
    assert set(MODELS[app].model_fields) == {spec.key for spec in specs_for(app)}


@pytest.mark.parametrize("app", APP_TYPES)
def test_config_params_types_match_the_catalog(app: AppType) -> None:
    for key, field in MODELS[app].model_fields.items():
        toggle = field.annotation
        assert toggle is not None
        params_annotation = toggle.model_fields["params"].annotation
        assert CATALOG[key].params in get_args(params_annotation), key


@pytest.mark.parametrize("spec", SPECS, ids=lambda spec: spec.key)
def test_spec_matches_the_deepeval_class(spec: MetricSpec) -> None:
    cls = getattr(deepeval_metrics, spec.class_name)
    parameters = set(inspect.signature(cls.__init__).parameters) - {"self"}
    assert "threshold" in parameters
    assert set(spec.params.model_fields) <= parameters
    if spec.uses_judge:
        assert "model" in parameters
    base = BaseConversationalMetric if spec.kind is MetricKind.MULTI_TURN else BaseMetric
    assert issubclass(cls, base)


@pytest.mark.parametrize("spec", SPECS, ids=lambda spec: spec.key)
def test_spec_is_internally_consistent(spec: MetricSpec) -> None:
    for name in (*spec.required_params, *spec.one_of_params):
        assert name in spec.params.model_fields
    assert spec.default_on <= spec.apps
    assert 0 <= spec.default_threshold <= 1
    assert spec.summary.endswith((".", "?", ")"))


def test_every_application_has_default_metrics() -> None:
    for app in APP_TYPES:
        assert any(app in spec.default_on for spec in specs_for(app)), app
