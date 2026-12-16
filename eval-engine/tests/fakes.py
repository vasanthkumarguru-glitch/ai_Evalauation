"""Test doubles and builders shared by the engine tests. No network, no API key."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import yaml
from deepeval.models import DeepEvalBaseLLM

from ai_eval.config.loader import LoadedConfig, load_config
from tests.conftest import REPO_ROOT

ENGINE_DATASET = "eval-engine/tests/fixtures/datasets/engine_goldens.yaml"


class FakeJudge(DeepEvalBaseLLM):  # type: ignore[no-untyped-call]
    """A judge that answers with a fixed reply. Metric tests patch `a_measure`, so it is rarely called."""

    def __init__(self, reply: str = "OK") -> None:
        self.reply = reply
        super().__init__("fake-judge")

    def load_model(self, *args: Any, **kwargs: Any) -> FakeJudge:
        return self

    def generate(self, *args: Any, **kwargs: Any) -> str:
        return self.reply

    async def a_generate(self, *args: Any, **kwargs: Any) -> str:
        return self.reply

    def get_model_name(self, *args: Any, **kwargs: Any) -> str:
        return "fake-judge"


def fake_judge_factory(_: Any) -> DeepEvalBaseLLM:
    return FakeJudge()


def agentic_config(
    tmp_path: Path,
    metrics: dict[str, dict[str, Any]],
    *,
    execution: dict[str, Any] | None = None,
    custom_metrics: list[dict[str, Any]] | None = None,
    mutate: Callable[[dict[str, Any]], None] | None = None,
) -> LoadedConfig:
    """A one-application config over the engine fixture goldens, written to `tmp_path`."""
    data: dict[str, Any] = {
        "version": 1,
        "execution": {"cache": False, **(execution or {})},
        "applications": {
            "agentic": {
                "enabled": True,
                "target": {"adapter": "chatkit", "api_url": "http://localhost:8000"},
                "dataset": ENGINE_DATASET,
                "metrics": metrics,
                "custom_metrics": custom_metrics or [],
            },
            "rag": {
                "enabled": False,
                "target": {"adapter": "anythingllm", "api_url": "http://localhost:3001", "workspace": "w"},
                "dataset": "datasets/rag/acme_air_goldens.yaml",
            },
        },
    }
    if mutate:
        mutate(data)
    path = tmp_path / "engine.config.yaml"
    path.write_text(yaml.safe_dump(data, sort_keys=False), encoding="utf-8")
    return load_config(path, root=REPO_ROOT, env={})


def single_turn(golden_id: str, answer: str = "Done.", **case: Any) -> dict[str, Any]:
    return {
        "application": "agentic",
        "golden_id": golden_id,
        "case": {"kind": "single_turn", "input": "question", "actual_output": answer, **case},
    }


def update_seat(seat: str = "14C") -> dict[str, Any]:
    return {"name": "update_seat", "input_parameters": {"confirmation_number": "LL0EZ6", "new_seat": seat}}
