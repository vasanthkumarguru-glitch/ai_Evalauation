"""What each target adapter can capture from the application under test."""

from __future__ import annotations

from dataclasses import dataclass

from ai_eval.config.models import AnythingLlmTarget, ChatKitTarget, HttpJsonTarget
from ai_eval.metrics.catalog import TCField


@dataclass(frozen=True)
class AdapterCapabilities:
    fields: frozenset[TCField]  # adapter-side test-case fields it can fill
    supports_ui: bool
    ui_hint: str = ""

    @property
    def conversations(self) -> bool:
        return TCField.TURNS in self.fields


def capabilities(target: ChatKitTarget | AnythingLlmTarget | HttpJsonTarget) -> AdapterCapabilities:
    """Capabilities of a configured target (http_json depends on its response mapping)."""
    if isinstance(target, ChatKitTarget):
        # Answer text from the SSE stream; tool calls, handoffs and guardrails from /chatkit/state.
        return AdapterCapabilities(
            frozenset({TCField.ACTUAL_OUTPUT, TCField.TOOLS_CALLED, TCField.TURNS}), supports_ui=True
        )
    if isinstance(target, AnythingLlmTarget):
        # textResponse + sources[].text (retrieval context); sessionId keeps chat history.
        return AdapterCapabilities(
            frozenset({TCField.ACTUAL_OUTPUT, TCField.RETRIEVAL_CONTEXT, TCField.TURNS}), supports_ui=True
        )
    fields = {TCField.ACTUAL_OUTPUT}
    if target.response.retrieval_context:
        fields.add(TCField.RETRIEVAL_CONTEXT)
    if target.response.tools_called:
        fields.add(TCField.TOOLS_CALLED)
    if target.conversation:
        fields.add(TCField.TURNS)
    return AdapterCapabilities(
        frozenset(fields),
        supports_ui=False,
        ui_hint="the http_json adapter has no page object; add one for your UI (docs/adding-your-own-app.md)",
    )


_FIELD_HINTS: dict[TCField, str] = {
    TCField.RETRIEVAL_CONTEXT: "retrieved chunks (retrieval_context)",
    TCField.TOOLS_CALLED: "tool calls (tools_called)",
    TCField.TURNS: "multi-turn conversations",
    TCField.ACTUAL_OUTPUT: "the answer text (actual_output)",
}


def describe_field(field: TCField) -> str:
    return _FIELD_HINTS.get(field, field.value)
