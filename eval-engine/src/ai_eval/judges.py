"""Judge LLMs for DeepEval's LLM-based metrics.

`build_judge` maps `judge.provider` to a `deepeval.models` class. The API key is read from the variable
named by `judge.api_key_env` and passed explicitly, so the config decides which key is used (never an
ambient default). Temperature: DeepEval drops it for models that reject it (the GPT-5 family), so
`temperature: 0` is safe to keep in the config.
"""

from __future__ import annotations

import inspect
import os
from collections.abc import Mapping
from typing import Any

import deepeval.models
from deepeval.models import DeepEvalBaseLLM

from ai_eval.config.models import JudgeConfig

PROVIDER_CLASSES: dict[str, str] = {
    "openai": "OpenAIModel",
    "azure_openai": "AzureOpenAIModel",
    "anthropic": "AnthropicModel",
    "gemini": "GeminiModel",
    "ollama": "OllamaModel",
    "bedrock": "AmazonBedrockModel",
}
_RESERVED_OPTIONS = {"model", "api_key", "temperature", "base_url"}


class JudgeError(RuntimeError):
    """The judge cannot be created or was used where no judge is allowed."""


class NullJudge(DeepEvalBaseLLM):  # type: ignore[no-untyped-call]
    """Stand-in for deterministic metrics whose constructor insists on a model (ToolCorrectnessMetric).

    It lets them run without an API key; if one ever calls the model, the metric fails loudly instead
    of silently spending tokens.
    """

    def __init__(self) -> None:
        super().__init__("none")

    def load_model(self, *args: Any, **kwargs: Any) -> NullJudge:
        return self

    def generate(self, *args: Any, **kwargs: Any) -> str:
        raise JudgeError("a deterministic metric unexpectedly called the judge LLM")

    async def a_generate(self, *args: Any, **kwargs: Any) -> str:
        raise JudgeError("a deterministic metric unexpectedly called the judge LLM")

    def get_model_name(self, *args: Any, **kwargs: Any) -> str:
        return "none (deterministic)"


def _accepted_parameters(cls: type) -> set[str]:
    parameters = inspect.signature(cls).parameters
    return {name for name, p in parameters.items() if p.kind not in (p.VAR_POSITIONAL, p.VAR_KEYWORD)}


def build_judge(cfg: JudgeConfig, env: Mapping[str, str] | None = None) -> DeepEvalBaseLLM:
    """Creates the configured judge. Raises `JudgeError` with an actionable message."""
    environment = os.environ if env is None else env
    cls = getattr(deepeval.models, PROVIDER_CLASSES[cfg.provider])
    accepted = _accepted_parameters(cls)
    kwargs: dict[str, Any] = {"model": cfg.model}

    if cfg.api_key_env:
        if "api_key" not in accepted:
            raise JudgeError(f"the {cfg.provider} judge takes no API key; remove judge.api_key_env")
        key = environment.get(cfg.api_key_env)
        if not key:
            raise JudgeError(f"environment variable {cfg.api_key_env} is not set; the judge needs it")
        kwargs["api_key"] = key
    if cfg.temperature is not None and "temperature" in accepted:
        kwargs["temperature"] = cfg.temperature
    if cfg.base_url is not None:
        if "base_url" not in accepted:
            raise JudgeError(f"the {cfg.provider} judge does not take a base_url")
        kwargs["base_url"] = cfg.base_url
    for name, value in cfg.options.items():
        if name in _RESERVED_OPTIONS or name not in accepted:
            allowed = ", ".join(sorted(accepted - _RESERVED_OPTIONS))
            raise JudgeError(f"judge.options.{name} is not an option of {cls.__name__} (allowed: {allowed})")
        kwargs[name] = value

    try:
        judge: DeepEvalBaseLLM = cls(**kwargs)
    except Exception as exc:
        raise JudgeError(f"cannot create the {cfg.provider} judge '{cfg.model}': {exc}") from exc
    return judge


def judge_name(judge: DeepEvalBaseLLM | None) -> str | None:
    return None if judge is None else str(judge.get_model_name())


def judge_check(judge: DeepEvalBaseLLM) -> str:
    """Makes one tiny call so a bad key or model name fails before a full run. Returns the reply."""
    result: Any = judge.generate("Reply with the single word OK.")  # native models return (text, cost)
    text = result[0] if isinstance(result, tuple) else result
    return str(text).strip()
