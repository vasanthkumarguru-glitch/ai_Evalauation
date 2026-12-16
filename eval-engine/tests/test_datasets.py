from __future__ import annotations

from collections import Counter
from pathlib import Path
from typing import Any

import pytest
from pydantic import ValidationError

from ai_eval.datasets import Dataset, load_dataset
from ai_eval.metrics.catalog import AppType, TCField
from tests.conftest import REPO_ROOT

SHIPPED: dict[AppType, Path] = {
    "agentic": REPO_ROOT / "datasets" / "agentic" / "airline_goldens.yaml",
    "rag": REPO_ROOT / "datasets" / "rag" / "acme_air_goldens.yaml",
    "chatbot": REPO_ROOT / "datasets" / "chatbot" / "acme_air_conversations.yaml",
}
#: Minimum sizes from the evaluation standards (docs/evaluation-standards.md).
MIN_GOLDENS: dict[AppType, int] = {"agentic": 10, "rag": 15, "chatbot": 8}
MIN_SMOKE = 5


def _golden(**overrides: Any) -> dict[str, Any]:
    return {"id": "g-one", "owner": "qa", "source": "spec", "input": "Hello?", **overrides}


@pytest.mark.parametrize("app", list(SHIPPED))
def test_shipped_datasets_meet_the_standards(app: AppType) -> None:
    dataset = load_dataset(SHIPPED[app])
    assert dataset.application == app
    assert len(dataset.goldens) >= MIN_GOLDENS[app]
    assert sum("smoke" in golden.tags for golden in dataset.goldens) >= MIN_SMOKE
    assert all(golden.owner and golden.source for golden in dataset.goldens)


def test_defaults_are_merged_and_golden_values_win() -> None:
    dataset = Dataset.model_validate(
        {
            "application": "rag",
            "defaults": {"owner": "qa-team", "source": "policy v1", "tags": ["regression"]},
            "goldens": [
                {"id": "a-1", "input": "Q1", "tags": ["smoke"]},
                {"id": "a-2", "input": "Q2", "owner": "someone-else"},
            ],
        }
    )
    first, second = dataset.goldens
    assert first.owner == "qa-team"
    assert first.source == "policy v1"
    assert first.tags == ["regression", "smoke"]
    assert second.owner == "someone-else"
    assert "defaults" not in dataset.model_dump()


def test_duplicate_ids_are_rejected() -> None:
    with pytest.raises(ValidationError, match="duplicate golden ids: g-one"):
        Dataset.model_validate({"application": "rag", "goldens": [_golden(), _golden()]})


@pytest.mark.parametrize(
    "golden",
    [
        _golden(user_turns=["Hi", "Bye"]),  # both input and user_turns
        {"id": "g-one", "owner": "qa", "source": "spec"},  # neither
    ],
)
def test_golden_is_single_turn_xor_conversation(golden: dict[str, Any]) -> None:
    with pytest.raises(ValidationError, match="set exactly one of 'input'"):
        Dataset.model_validate({"application": "chatbot", "goldens": [golden]})


def test_owner_and_source_are_required() -> None:
    with pytest.raises(ValidationError) as info:
        Dataset.model_validate({"application": "rag", "goldens": [{"id": "g-one", "input": "Q"}]})
    missing = Counter(str(error["loc"][-1]) for error in info.value.errors())
    assert missing == Counter({"owner": 1, "source": 1})


def test_empty_expected_tools_means_no_tool_should_be_called() -> None:
    dataset = Dataset.model_validate({"application": "agentic", "goldens": [_golden(expected_tools=[])]})
    (golden,) = dataset.goldens
    assert golden.provides(TCField.EXPECTED_TOOLS)
    assert not golden.provides(TCField.CONTEXT)
    assert dataset.single_turn == [golden]
    assert dataset.conversations == []
