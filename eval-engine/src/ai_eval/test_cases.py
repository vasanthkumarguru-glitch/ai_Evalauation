"""Builds DeepEval test cases from a golden (what was expected) and a captured case (what happened),
and decides, per metric, whether it can score that pair."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

from deepeval.test_case import ConversationalTestCase, LLMTestCase, ToolCall, Turn

from ai_eval.contract import ConversationCase, SingleTurnCase, ToolCallIn
from ai_eval.datasets import ExpectedTool, Golden
from ai_eval.metrics.catalog import ADAPTER_FIELDS, GOLDEN_FIELDS, TCField
from ai_eval.plan import PlannedMetric

AnyTestCase = LLMTestCase | ConversationalTestCase
AnyCase = SingleTurnCase | ConversationCase


class CaseMismatchError(ValueError):
    """The captured case does not fit the golden (single-turn vs conversation)."""


def _tool_call(call: ToolCallIn) -> ToolCall:
    return ToolCall(
        name=call.name,
        input_parameters=call.input_parameters,
        output=call.output,
        description=call.description,
        reasoning=call.reasoning,
    )


def _expected_tools(tools: list[ExpectedTool] | None) -> list[ToolCall] | None:
    if tools is None:
        return None
    return [ToolCall(name=tool.name, input_parameters=tool.input_parameters) for tool in tools]


def _calls(calls: list[ToolCallIn] | None) -> list[ToolCall] | None:
    return None if calls is None else [_tool_call(call) for call in calls]


def build_test_case(golden: Golden, case: AnyCase) -> AnyTestCase:
    """Merges the golden's expectations with what the application produced."""
    if isinstance(case, SingleTurnCase):
        if golden.is_conversation:
            raise CaseMismatchError(f"golden '{golden.id}' is a conversation; send a 'conversation' case")
        return LLMTestCase(
            name=golden.id,
            tags=golden.tags or None,
            input=case.input,
            actual_output=case.actual_output,
            expected_output=golden.expected_output,
            context=golden.context,
            retrieval_context=case.retrieval_context,
            tools_called=_calls(case.tools_called),
            expected_tools=_expected_tools(golden.expected_tools),
            completion_time=None if case.latency_ms is None else case.latency_ms / 1000,
        )
    if not golden.is_conversation:
        raise CaseMismatchError(f"golden '{golden.id}' is single-turn; send a 'single_turn' case")
    return ConversationalTestCase(
        name=golden.id,
        tags=golden.tags or None,
        turns=[
            Turn(
                role=turn.role,
                content=turn.content,
                retrieval_context=turn.retrieval_context,
                tools_called=_calls(turn.tools_called),
                latency_ms=turn.latency_ms,
            )
            for turn in case.turns
        ],
        scenario=golden.scenario,
        expected_outcome=golden.expected_outcome,
        chatbot_role=golden.chatbot_role,
        context=golden.context,
        expected_tools=_expected_tools(golden.expected_tools),
    )


@dataclass(frozen=True)
class Applicability:
    status: Literal["run", "skip", "error"]
    reason: str | None = None


RUN = Applicability("run")


def _captured(field: TCField, case: AnyCase) -> bool:
    if isinstance(case, SingleTurnCase):
        values = {
            TCField.ACTUAL_OUTPUT: case.actual_output,
            TCField.RETRIEVAL_CONTEXT: case.retrieval_context,
            TCField.TOOLS_CALLED: case.tools_called,
        }
        return values.get(field) is not None
    assistant = [turn for turn in case.turns if turn.role == "assistant"]
    if field is TCField.TURNS:
        return bool(case.turns)
    if field is TCField.RETRIEVAL_CONTEXT:
        return any(turn.retrieval_context is not None for turn in assistant)
    if field is TCField.TOOLS_CALLED:
        return any(turn.tools_called is not None for turn in assistant)
    return False


def applicability(planned: PlannedMetric, golden: Golden, case: AnyCase) -> Applicability:
    """`run`, `skip` (the golden does not define what this metric compares against) or `error` (the
    application's answer lacks a field the adapter should have captured)."""
    is_conversation = isinstance(case, ConversationCase)
    if (planned.kind == "multi_turn") != is_conversation:
        kind = "conversations" if planned.kind == "multi_turn" else "single-turn goldens"
        return Applicability("skip", f"{planned.key} scores {kind}")
    for field in planned.requires:
        if field in GOLDEN_FIELDS and field is not TCField.INPUT and not golden.provides(field):
            return Applicability("skip", f"golden '{golden.id}' defines no {field.value}")
    for field in planned.requires:
        if field in ADAPTER_FIELDS and not _captured(field, case):
            return Applicability("error", f"the answer has no {field.value}: the adapter did not capture it")
    return RUN
