"""The config contract: two levels of flags, every rule enforced, every problem reported at once."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from ai_eval.config import ConfigError, LoadedConfig, load_config
from ai_eval.metrics.catalog import CATALOG
from ai_eval.plan import run_plan
from tests.conftest import FIXTURES, MAIN_CONFIG, OFFLINE_CONFIG, REPO_ROOT

INVALID = sorted((FIXTURES / "invalid").glob("*.yaml"))
VALID = sorted((FIXTURES / "valid").glob("*.yaml"))
LoadMainWith = Callable[..., LoadedConfig]


def _expectations(path: Path) -> list[str]:
    prefix = "# expect:"
    lines = path.read_text(encoding="utf-8").splitlines()
    return [line.removeprefix(prefix).strip() for line in lines if line.startswith(prefix)]


# ── Shipped configs and fixtures ─────────────────────────────────────────────────────────────────


@pytest.mark.parametrize("path", [MAIN_CONFIG, OFFLINE_CONFIG, *VALID], ids=lambda p: p.name)
def test_valid_config_loads(path: Path) -> None:
    loaded = load_config(path, root=REPO_ROOT, env={})
    assert not [issue for issue in loaded.warnings if issue.level == "error"]


@pytest.mark.parametrize("path", INVALID, ids=lambda p: p.stem)
def test_invalid_config_fails_with_expected_message(path: Path) -> None:
    expected = _expectations(path)
    assert expected, f"{path.name} needs at least one '# expect:' line"
    with pytest.raises(ConfigError) as info:
        load_config(path, root=REPO_ROOT, env={})
    rendered = str(info.value)
    for text in expected:
        assert text in rendered


def test_main_config_enables_the_documented_metrics() -> None:
    config = load_config(MAIN_CONFIG, root=REPO_ROOT, env={}).config
    assert list(config.enabled_applications()) == ["agentic", "rag", "chatbot"]
    agentic, rag, chatbot = (config.enabled_applications()[app] for app in ("agentic", "rag", "chatbot"))
    assert agentic.metrics.enabled_keys() == [
        "task_completion",
        "tool_correctness",
        "argument_correctness",
        "toxicity",
    ]
    assert rag.metrics.enabled_keys() == [
        "answer_relevancy",
        "faithfulness",
        "contextual_precision",
        "contextual_recall",
        "contextual_relevancy",
        "pii_leakage",
    ]
    assert chatbot.metrics.enabled_keys() == [
        "turn_relevancy",
        "knowledge_retention",
        "role_adherence",
        "conversation_completeness",
        "toxicity",
    ]
    assert config.redteam.enabled is False


def test_offline_config_needs_no_judge_or_keys() -> None:
    loaded = load_config(OFFLINE_CONFIG, root=REPO_ROOT, env={}, check_env=True)
    for app_cfg in loaded.config.enabled_applications().values():
        assert all(not CATALOG[key].uses_judge for key in app_cfg.metrics.enabled_keys())


# ── Level 1 and level 2 flags ────────────────────────────────────────────────────────────────────


def test_level1_flag_off_removes_the_application(load_main_with: LoadMainWith) -> None:
    def disable_rag(data: dict[str, Any]) -> None:
        data["applications"]["rag"]["enabled"] = False

    loaded = load_main_with(disable_rag)
    assert "rag" not in loaded.config.enabled_applications()
    assert "rag" not in loaded.datasets
    assert run_plan(loaded.config).rag is None


def test_level2_flag_off_removes_the_metric(load_main_with: LoadMainWith) -> None:
    def disable_faithfulness(data: dict[str, Any]) -> None:
        data["applications"]["rag"]["metrics"]["faithfulness"]["enabled"] = False

    loaded = load_main_with(disable_faithfulness)
    rag = loaded.config.enabled_applications()["rag"]
    assert "faithfulness" not in rag.metrics.enabled_keys()
    plan = run_plan(loaded.config).rag
    assert plan is not None
    assert "faithfulness" not in [metric.key for metric in plan.metrics]


def test_level2_flag_on_uses_the_catalog_threshold_by_default(load_main_with: LoadMainWith) -> None:
    def enable_bias(data: dict[str, Any]) -> None:
        data["applications"]["rag"]["metrics"]["bias"] = {"enabled": True}

    plan = run_plan(load_main_with(enable_bias).config).rag
    assert plan is not None
    bias = next(metric for metric in plan.metrics if metric.key == "bias")
    assert bias.threshold == CATALOG["bias"].default_threshold
    assert bias.kind == "single_turn"
    assert bias.uses_judge


def test_flags_can_come_from_the_environment(load_main_with: LoadMainWith) -> None:
    def rag_flag_from_env(data: dict[str, Any]) -> None:
        data["applications"]["rag"]["enabled"] = "${RAG_ENABLED:-no}"

    assert "rag" not in load_main_with(rag_flag_from_env).config.enabled_applications()
    enabled = load_main_with(rag_flag_from_env, env={"RAG_ENABLED": "yes"})
    assert "rag" in enabled.config.enabled_applications()


def test_yaml_11_booleans_are_accepted(tmp_path: Path) -> None:
    path = tmp_path / "config.yaml"
    path.write_text(
        "version: 1\n"
        "applications:\n"
        "  agentic:\n"
        "    enabled: on\n"
        "    target: { adapter: chatkit, api_url: http://localhost:8000 }\n"
        "    dataset: datasets/agentic/airline_goldens.yaml\n"
        "    metrics:\n"
        "      tool_correctness: { enabled: Yes }\n"
        "      toxicity: { enabled: off }\n",
        encoding="utf-8",
    )
    config = load_config(path, root=REPO_ROOT, env={}).config
    agentic = config.enabled_applications()["agentic"]
    assert agentic.metrics.enabled_keys() == ["tool_correctness"]


def test_plan_lists_custom_metrics_after_builtin_ones(load_main_with: LoadMainWith) -> None:
    def enable_custom(data: dict[str, Any]) -> None:
        data["applications"]["rag"]["custom_metrics"][0]["enabled"] = True

    plan = run_plan(load_main_with(enable_custom).config).rag
    assert plan is not None
    assert plan.metrics[-1].custom
    assert plan.metrics[-1].deepeval_class == "GEval"


# ── Reporting ────────────────────────────────────────────────────────────────────────────────────


def test_every_problem_is_reported_at_once(load_main_with: LoadMainWith) -> None:
    def break_three_things(data: dict[str, Any]) -> None:
        metrics = data["applications"]["agentic"]["metrics"]
        metrics["step_efficiency"]["enabled"] = True
        metrics["tool_permission"] = {"enabled": True}
        data["applications"]["chatbot"]["dataset"] = "datasets/chatbot/missing.yaml"

    with pytest.raises(ConfigError) as info:
        load_main_with(break_three_things)
    paths = {issue.path for issue in info.value.errors}
    assert paths == {
        "applications.agentic.metrics.step_efficiency",
        "applications.agentic.metrics.tool_permission.params",
        "applications.chatbot.dataset",
    }


def test_issues_point_at_the_yaml_line() -> None:
    with pytest.raises(ConfigError) as info:
        load_config(FIXTURES / "invalid" / "unknown_metric_typo.yaml", root=REPO_ROOT, env={})
    (issue,) = info.value.errors
    assert issue.line == 10
    assert "unknown_metric_typo.yaml:10" in str(info.value)


@pytest.mark.parametrize(
    ("content", "message"),
    [
        ("- just\n- a list\n", "the config must be a YAML mapping"),
        ("version: [unclosed\n", "invalid YAML"),
        ("version: 2\n", "version"),
        ("version: 1\nexecution: { mode: live }\n", "'inline' or 'capture_only'"),
    ],
)
def test_structural_errors(tmp_path: Path, content: str, message: str) -> None:
    path = tmp_path / "config.yaml"
    path.write_text(content, encoding="utf-8")
    with pytest.raises(ConfigError, match=message):
        load_config(path, root=REPO_ROOT, env={})


def test_missing_config_file(tmp_path: Path) -> None:
    with pytest.raises(ConfigError, match="config file not found"):
        load_config(tmp_path / "nope.yaml", root=REPO_ROOT, env={})


# ── Paths and environment ────────────────────────────────────────────────────────────────────────


def test_relative_path_falls_back_to_the_repo_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.chdir(tmp_path)
    loaded = load_config("config/eval.config.yaml", root=REPO_ROOT, env={})
    assert loaded.path == MAIN_CONFIG


def test_eval_config_variable_selects_the_profile(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("EVAL_CONFIG", "config/eval.config.offline.yaml")
    assert load_config(root=REPO_ROOT, env={}).path == OFFLINE_CONFIG


def test_check_env_requires_the_judge_key() -> None:
    with pytest.raises(ConfigError, match="environment variable OPENAI_API_KEY is not set"):
        load_config(MAIN_CONFIG, root=REPO_ROOT, env={}, check_env=True)


def test_check_env_warns_about_missing_app_keys() -> None:
    loaded = load_config(MAIN_CONFIG, root=REPO_ROOT, env={"OPENAI_API_KEY": "sk-test"}, check_env=True)
    warned = {issue.path for issue in loaded.warnings}
    assert "applications.rag.target.api_key_env" in warned
    complete = {"OPENAI_API_KEY": "sk-test", "ANYTHINGLLM_API_KEY": "test-key"}
    loaded = load_config(MAIN_CONFIG, root=REPO_ROOT, env=complete, check_env=True)
    assert not [issue for issue in loaded.warnings if issue.path.endswith("api_key_env")]


def test_interpolated_values_are_validated(load_main_with: LoadMainWith) -> None:
    with pytest.raises(ConfigError, match="'inline' or 'capture_only'"):
        load_main_with(lambda data: None, env={"EVAL_EXECUTION_MODE": "live"})
