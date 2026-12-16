"""The HTTP/JSONL contract between Playwright and the eval engine.

Playwright sends what the application *produced* (answer, retrieved chunks, tool calls, turns) plus
the golden id; the engine adds what was *expected* from the golden itself, so expectations live in one
place. The same `EvaluateRequest` is written to capture files for offline re-scoring. The JSON Schema
of `EvalApiContract` generates `e2e/support/eval-api.types.ts`.
"""

from __future__ import annotations

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, JsonValue

from ai_eval.metrics.catalog import AppType
from ai_eval.plan import PlannedKind


class Payload(BaseModel):
    """Strict (unknown keys rejected) but, unlike config models, never rewrites the text it carries."""

    model_config = ConfigDict(extra="forbid", frozen=True, json_schema_serialization_defaults_required=True)


class ToolCallIn(Payload):
    name: str = Field(min_length=1)
    input_parameters: dict[str, JsonValue] | None = None
    output: JsonValue = None
    description: str | None = None
    reasoning: str | None = None


class SingleTurnCase(Payload):
    """One question and the application's answer."""

    kind: Literal["single_turn"]
    input: str
    actual_output: str
    retrieval_context: list[str] | None = Field(
        default=None, description="Retrieved chunks; null when the adapter does not capture sources."
    )
    tools_called: list[ToolCallIn] | None = Field(
        default=None, description="Tools the agent called; [] = none, null = not captured."
    )
    latency_ms: int | None = Field(default=None, ge=0)


class TurnIn(Payload):
    role: Literal["user", "assistant"]
    content: str
    retrieval_context: list[str] | None = None
    tools_called: list[ToolCallIn] | None = None
    latency_ms: int | None = Field(default=None, ge=0)


class ConversationCase(Payload):
    """A whole conversation: the golden's user turns and the application's replies."""

    kind: Literal["conversation"]
    turns: list[TurnIn] = Field(min_length=1)


Case = Annotated[SingleTurnCase | ConversationCase, Field(discriminator="kind")]


class EvaluateRequest(Payload):
    application: AppType
    golden_id: str = Field(min_length=1)
    case: Case
    run_id: str | None = None
    metadata: dict[str, JsonValue] = Field(default_factory=dict)


MetricStatus = Literal["passed", "failed", "skipped", "error"]


class MetricResult(Payload):
    metric: str
    deepeval_class: str
    kind: PlannedKind
    custom: bool
    status: MetricStatus
    score: float | None = Field(description="Mean over `repeat` measurements.")
    scores: list[float] = Field(description="One score per measurement.")
    threshold: float
    success: bool | None = Field(description="DeepEval's verdict (all measurements must pass).")
    reason: str | None
    error: str | None
    evaluation_cost: float | None
    duration_ms: int
    judge: str | None
    cached: bool


class EvaluateResponse(Payload):
    application: AppType
    golden_id: str
    run_id: str | None
    passed: bool = Field(description="No metric failed or errored (skipped metrics do not count).")
    results: list[MetricResult]


class CaptureRecord(Payload):
    """One line of a capture file (reports/captures/<run-id>/*.jsonl)."""

    schema_version: Literal[1] = 1
    captured_at: str = Field(description="ISO 8601 timestamp.")
    interface: Literal["api", "ui"]
    project: str | None = Field(default=None, description="Playwright project, e.g. rag-api.")
    request: EvaluateRequest
    response: EvaluateResponse | None = Field(default=None, description="Inline verdict, if scored.")


class HealthResponse(Payload):
    status: Literal["ok"]
    version: str
    config_path: str
    applications: list[AppType]
    judge: str | None
    mode: Literal["inline", "capture_only"]


class EvalApiContract(Payload):
    """Schema root that bundles every contract type (only used to generate TypeScript types)."""

    request: EvaluateRequest
    response: EvaluateResponse
    capture: CaptureRecord
    health: HealthResponse
