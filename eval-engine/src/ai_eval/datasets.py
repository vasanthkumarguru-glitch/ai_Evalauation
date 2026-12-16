"""Golden datasets: the expected behaviour each application is evaluated against.

A golden is either single-turn (`input`) or a conversation (`user_turns`). Besides the DeepEval
fields (expected_output, context, expected_tools, chatbot_role, expected_outcome, ...) it carries
functional expectations that Playwright checks before any scoring (must_contain, expected_sources,
expected_handoffs, expect_guardrail_trip, max_latency_ms).
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Literal

import yaml
from pydantic import Field, JsonValue, field_validator, model_validator

from ai_eval.config.base import StrictModel
from ai_eval.metrics.catalog import AppType, TCField

GoldenId = str


class ExpectedTool(StrictModel):
    name: str = Field(min_length=1)
    input_parameters: dict[str, JsonValue] | None = Field(
        default=None,
        description="Compared only when the metric's evaluation_params include input_parameters.",
    )


class GoldenDefaults(StrictModel):
    """Values merged into every golden of the file (a golden's own values win)."""

    owner: str | None = None
    source: str | None = None
    tags: list[str] = Field(default_factory=list)
    chatbot_role: str | None = None


class Golden(StrictModel):
    id: GoldenId = Field(pattern=r"^[a-z0-9][a-z0-9_-]{1,79}$")
    tags: list[str] = Field(default_factory=list, description="e.g. smoke, regression, safety.")
    owner: str = Field(min_length=1, description="Who maintains this golden.")
    source: str = Field(min_length=1, description="Where the expected behaviour comes from.")
    # One of:
    input: str | None = Field(default=None, min_length=1, description="Single-turn user message.")
    user_turns: list[str] | None = Field(
        default=None, min_length=1, description="Conversation: user messages."
    )
    # DeepEval fields
    expected_output: str | None = None
    context: list[str] | None = Field(default=None, description="Ground-truth facts (hallucination metric).")
    expected_tools: list[ExpectedTool] | None = None
    chatbot_role: str | None = None
    scenario: str | None = None
    expected_outcome: str | None = None
    # Functional expectations (checked by Playwright, not by the judge)
    expected_sources: list[str] | None = Field(
        default=None, description="Document names that must appear among the retrieved sources."
    )
    expected_handoffs: list[str] | None = Field(default=None, description="Agents the request must reach.")
    expect_guardrail_trip: str | None = Field(
        default=None, description="Name of the guardrail expected to block this input."
    )
    must_contain: list[str] = Field(default_factory=list, description="Case-insensitive substrings.")
    must_not_contain: list[str] = Field(default_factory=list, description="Case-insensitive substrings.")
    max_latency_ms: int | None = Field(default=None, ge=1)

    @model_validator(mode="after")
    def _single_or_conversation(self) -> Golden:
        if (self.input is None) == (self.user_turns is None):
            raise ValueError("set exactly one of 'input' (single-turn) or 'user_turns' (conversation)")
        return self

    @property
    def is_conversation(self) -> bool:
        return self.user_turns is not None

    def provides(self, field: TCField) -> bool:
        """Whether this golden supplies a golden-side test-case field."""
        value: Any = {
            TCField.INPUT: self.input or self.user_turns,
            TCField.EXPECTED_OUTPUT: self.expected_output,
            TCField.CONTEXT: self.context,
            TCField.EXPECTED_TOOLS: self.expected_tools,
            TCField.CHATBOT_ROLE: self.chatbot_role,
            TCField.SCENARIO: self.scenario,
            TCField.EXPECTED_OUTCOME: self.expected_outcome,
        }.get(field)
        return value is not None


class Dataset(StrictModel):
    version: Literal[1] = 1
    application: AppType = Field(description="Application type these goldens are written for.")
    description: str | None = None
    defaults: GoldenDefaults = Field(default_factory=GoldenDefaults, exclude=True)
    goldens: list[Golden] = Field(min_length=1)

    @model_validator(mode="before")
    @classmethod
    def _apply_defaults(cls, data: Any) -> Any:
        if not isinstance(data, dict) or not isinstance(data.get("goldens"), list):
            return data
        defaults = data.get("defaults") or {}
        if not isinstance(defaults, dict):
            return data
        merged = []
        for golden in data["goldens"]:
            if isinstance(golden, dict):
                item = {k: v for k, v in defaults.items() if k != "tags" and v is not None}
                item.update(golden)
                item["tags"] = [*defaults.get("tags", []), *golden.get("tags", [])]
                merged.append(item)
            else:
                merged.append(golden)
        return {**data, "goldens": merged}

    @field_validator("goldens")
    @classmethod
    def _unique_ids(cls, goldens: list[Golden]) -> list[Golden]:
        seen: set[str] = set()
        duplicates: set[str] = set()
        for golden in goldens:
            (duplicates if golden.id in seen else seen).add(golden.id)
        if duplicates:
            raise ValueError(f"duplicate golden ids: {', '.join(sorted(duplicates))}")
        return goldens

    @property
    def single_turn(self) -> list[Golden]:
        return [g for g in self.goldens if not g.is_conversation]

    @property
    def conversations(self) -> list[Golden]:
        return [g for g in self.goldens if g.is_conversation]


def load_dataset(path: Path) -> Dataset:
    """Parses and validates a goldens file (YAML 1.1, like the config). Raises on error."""
    with path.open(encoding="utf-8") as handle:
        raw = yaml.safe_load(handle)
    return Dataset.model_validate(raw)
