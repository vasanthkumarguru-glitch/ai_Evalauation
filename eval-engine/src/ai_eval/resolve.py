"""The resolved-run envelope printed by `ai-eval resolve` and consumed by the TypeScript side.

It contains the validated config with every default filled in, the run plan (enabled metrics with
effective thresholds), the parsed datasets of enabled applications and any warnings. Its JSON Schema
(serialization mode) generates `e2e/support/config.types.ts`.
"""

from __future__ import annotations

from typing import Any, Literal

from ai_eval.config.base import StrictModel
from ai_eval.config.loader import LoadedConfig
from ai_eval.config.models import EvalConfig
from ai_eval.datasets import Dataset
from ai_eval.plan import RunPlan, run_plan


class ResolvedIssue(StrictModel):
    level: Literal["error", "warning"]
    path: str
    message: str
    line: int | None = None


class ResolvedDatasets(StrictModel):
    agentic: Dataset | None = None
    rag: Dataset | None = None
    chatbot: Dataset | None = None


class ResolvedRun(StrictModel):
    """Output of `ai-eval resolve`."""

    schema_version: Literal[1] = 1
    config_path: str
    root: str
    config: EvalConfig
    plan: RunPlan
    datasets: ResolvedDatasets
    warnings: list[ResolvedIssue]


def build_resolved(loaded: LoadedConfig) -> ResolvedRun:
    return ResolvedRun(
        config_path=str(loaded.path),
        root=str(loaded.root),
        config=loaded.config,
        plan=run_plan(loaded.config),
        datasets=ResolvedDatasets(**loaded.datasets),
        warnings=[
            ResolvedIssue(level=w.level, path=w.path, message=w.message, line=w.line) for w in loaded.warnings
        ],
    )


def resolved_json(loaded: LoadedConfig) -> dict[str, Any]:
    return build_resolved(loaded).model_dump(mode="json")
