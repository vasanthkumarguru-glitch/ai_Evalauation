from __future__ import annotations

from typing import Any

import pytest
from deepeval.test_case import ConversationalTestCase, LLMTestCase

from ai_eval.contract import ConversationCase, SingleTurnCase
from ai_eval.datasets import Golden
from ai_eval.metrics.catalog import TCField
from ai_eval.plan import PlannedMetric
from ai_eval.test_cases import CaseMismatchError, applicability, build_test_case


def _golden(**fields: Any) -> Golden:
    return Golden.model_validate({"id": "g-1", "owner": "qa", "source": "spec", **fields})


def _planned(key: str, kind: str, *requires: TCField) -> PlannedMetric:
    return PlannedMetric(
        key=key,
        deepeval_class="X",
        kind=kind,  # type: ignore[arg-type]
        threshold=0.5,
        uses_judge=False,
        custom=False,
        requires=list(requires),
    )


SINGLE = SingleTurnCase(
    kind="single_turn",
    input="Move me to 14C",
    actual_output="Done",
    tools_called=[{"name": "update_seat", "input_parameters": {"new_seat": "14C"}}],  # type: ignore[list-item]
    latency_ms=1500,
)
CONVERSATION = ConversationCase.model_validate(
    {
        "kind": "conversation",
        "turns": [
            {"role": "user", "content": "Hi"},
            {"role": "assistant", "content": "Hello!", "tools_called": []},
        ],
    }
)


def test_single_turn_case_merges_golden_expectations() -> None:
    golden = _golden(
        input="Move me to 14C",
        expected_output="Seat changed",
        context=["Seats can be changed online."],
        expected_tools=[{"name": "update_seat"}],
        tags=["smoke"],
    )
    case = build_test_case(golden, SINGLE)
    assert isinstance(case, LLMTestCase)
    assert case.name == "g-1"
    assert case.expected_output == "Seat changed"
    assert case.context == ["Seats can be changed online."]
    assert case.tools_called is not None
    assert case.tools_called[0].input_parameters == {"new_seat": "14C"}
    assert case.expected_tools is not None
    assert [tool.name for tool in case.expected_tools] == ["update_seat"]
    assert case.completion_time == 1.5


def test_conversation_case_carries_role_and_outcome() -> None:
    golden = _golden(user_turns=["Hi"], chatbot_role="ACME Air assistant", expected_outcome="Greets")
    case = build_test_case(golden, CONVERSATION)
    assert isinstance(case, ConversationalTestCase)
    assert [turn.role for turn in case.turns] == ["user", "assistant"]
    assert case.chatbot_role == "ACME Air assistant"
    assert case.expected_outcome == "Greets"


def test_case_kind_must_match_the_golden() -> None:
    with pytest.raises(CaseMismatchError, match="is a conversation"):
        build_test_case(_golden(user_turns=["Hi"]), SINGLE)
    with pytest.raises(CaseMismatchError, match="is single-turn"):
        build_test_case(_golden(input="Hi"), CONVERSATION)


def test_applicability_rules() -> None:
    golden = _golden(input="Hi", expected_tools=[])
    tool_correctness = _planned(
        "tool_correctness", "single_turn", TCField.INPUT, TCField.TOOLS_CALLED, TCField.EXPECTED_TOOLS
    )
    exact_match = _planned("exact_match", "single_turn", TCField.INPUT, TCField.EXPECTED_OUTPUT)
    faithfulness = _planned("faithfulness", "single_turn", TCField.INPUT, TCField.RETRIEVAL_CONTEXT)
    retention = _planned("knowledge_retention", "multi_turn", TCField.TURNS)

    assert applicability(tool_correctness, golden, SINGLE).status == "run"  # [] still means "expect none"
    skip = applicability(exact_match, golden, SINGLE)
    assert (skip.status, skip.reason) == ("skip", "golden 'g-1' defines no expected_output")
    error = applicability(faithfulness, golden, SINGLE)
    assert error.status == "error"
    assert error.reason is not None
    assert "retrieval_context" in error.reason
    assert applicability(retention, golden, SINGLE).status == "skip"


def test_conversation_fields_come_from_assistant_turns() -> None:
    golden = _golden(user_turns=["Hi"])
    tool_use = _planned("tool_use", "multi_turn", TCField.TURNS, TCField.TOOLS_CALLED)
    turn_faithfulness = _planned("turn_faithfulness", "multi_turn", TCField.TURNS, TCField.RETRIEVAL_CONTEXT)
    assert applicability(tool_use, golden, CONVERSATION).status == "run"
    assert applicability(turn_faithfulness, golden, CONVERSATION).status == "error"
