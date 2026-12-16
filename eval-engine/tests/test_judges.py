from __future__ import annotations

import importlib.util
from pathlib import Path

import pytest
from deepeval.models import OpenAIModel

from ai_eval.config import ConfigError, load_config
from ai_eval.config.models import JudgeConfig
from ai_eval.judges import JudgeError, NullJudge, build_judge, judge_check, judge_name
from tests.conftest import REPO_ROOT
from tests.fakes import FakeJudge


def test_openai_judge_uses_the_key_named_in_the_config() -> None:
    judge = build_judge(JudgeConfig(model="gpt-5.4"), env={"OPENAI_API_KEY": "sk-test"})
    assert isinstance(judge, OpenAIModel)
    assert judge_name(judge) == "gpt-5.4"
    assert judge.api_key is not None
    assert judge.api_key.get_secret_value() == "sk-test"


def test_gpt5_temperature_is_left_to_deepeval() -> None:
    judge = build_judge(JudgeConfig(model="gpt-5.4", temperature=0), env={"OPENAI_API_KEY": "sk-test"})
    assert isinstance(judge, OpenAIModel)
    assert judge.supports_temperature() is False  # DeepEval drops the parameter for GPT-5 models


def test_other_providers_read_their_own_key_variable() -> None:
    assert JudgeConfig(provider="anthropic").api_key_env == "ANTHROPIC_API_KEY"
    assert JudgeConfig(provider="azure_openai").api_key_env == "AZURE_OPENAI_API_KEY"
    assert JudgeConfig(provider="gemini").api_key_env == "GOOGLE_API_KEY"
    assert JudgeConfig(provider="ollama").api_key_env is None
    assert JudgeConfig(provider="bedrock").api_key_env is None
    assert JudgeConfig(provider="anthropic", api_key_env="MY_VAR").api_key_env == "MY_VAR"


@pytest.mark.skipif(importlib.util.find_spec("anthropic") is not None, reason="anthropic SDK installed")
def test_a_missing_provider_sdk_is_a_judge_error() -> None:
    cfg = JudgeConfig(provider="anthropic", model="claude-sonnet-4-5")
    with pytest.raises(JudgeError, match="requires the `anthropic` package"):
        build_judge(cfg, env={"ANTHROPIC_API_KEY": "test-key"})


def test_missing_key_is_reported_by_name() -> None:
    with pytest.raises(JudgeError, match="OPENAI_API_KEY is not set"):
        build_judge(JudgeConfig(), env={})


def test_unknown_option_lists_the_allowed_ones() -> None:
    cfg = JudgeConfig(options={"deployment": "x"})
    with pytest.raises(JudgeError, match=r"judge\.options\.deployment is not an option of OpenAIModel"):
        build_judge(cfg, env={"OPENAI_API_KEY": "sk-test"})


def test_keyless_provider_with_a_key_variable_is_a_config_error(tmp_path: Path) -> None:
    path = tmp_path / "config.yaml"
    path.write_text(
        "version: 1\njudge: { provider: ollama, api_key_env: OLLAMA_HOST_VAR }\n", encoding="utf-8"
    )
    with pytest.raises(ConfigError, match="the ollama judge takes no API key"):
        load_config(path, root=REPO_ROOT, env={})


@pytest.mark.asyncio
async def test_null_judge_refuses_to_be_called() -> None:
    judge = NullJudge()
    with pytest.raises(JudgeError, match="deterministic metric"):
        judge.generate("prompt")
    with pytest.raises(JudgeError, match="deterministic metric"):
        await judge.a_generate("prompt")


def test_judge_check_returns_the_reply() -> None:
    assert judge_check(FakeJudge(" OK ")) == "OK"
