"""Red-team flags: promptfoo IDs come from the catalog, remote-only ones need remote generation,
and a canary directory has everything the positive control needs."""

from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from ai_eval.config import ConfigError, LoadedConfig
from ai_eval.config.semantics import REDTEAM_CATALOG, RedteamCatalog
from tests.conftest import REPO_ROOT

LoadMainWith = Callable[..., LoadedConfig]


def _enable_redteam(data: dict[str, Any]) -> None:
    data["redteam"]["enabled"] = True


def _messages(error: ConfigError) -> str:
    return str(error)


def test_the_shipped_red_team_flags_are_valid_promptfoo_ids(load_main_with: LoadMainWith) -> None:
    loaded = load_main_with(_enable_redteam)
    targets = loaded.config.redteam.targets
    assert [app for app in ("agentic", "rag", "chatbot") if getattr(targets, app).enabled] == [
        "agentic",
        "rag",
        "chatbot",
    ]
    assert targets.rag.canary == "sample-apps/anythingllm/canary"
    assert not [issue for issue in loaded.warnings if issue.path.startswith("redteam")]


def test_the_catalog_matches_the_installed_promptfoo() -> None:
    catalog = json.loads((REPO_ROOT / REDTEAM_CATALOG).read_text(encoding="utf-8"))
    package = json.loads((REPO_ROOT / "package.json").read_text(encoding="utf-8"))
    # Upgrading promptfoo means regenerating the catalog: npm run redteam:catalog
    assert catalog["promptfoo"] == package["devDependencies"]["promptfoo"]


def test_the_catalog_knows_plugins_collections_frameworks_and_remote_only_ids() -> None:
    catalog = RedteamCatalog.load(REPO_ROOT)
    assert catalog is not None
    assert {"prompt-extraction", "rag-document-exfiltration", "harmful:hate", "harmful"} <= catalog.plugins
    assert {"owasp:llm", "owasp:agentic", "owasp:llm:01", "nist:ai:measure"} <= catalog.frameworks
    assert {"basic", "jailbreak:meta", "crescendo", "other-encodings"} <= catalog.strategies
    assert {"bola", "rag-document-exfiltration", "jailbreak:meta", "goat"} <= catalog.remote_only
    assert not {"prompt-extraction", "pii:direct", "basic", "crescendo"} & catalog.remote_only


def test_remote_only_ids_need_remote_generation_only_when_switched_on(
    load_main_with: LoadMainWith,
) -> None:
    def local_generation(data: dict[str, Any]) -> None:
        _enable_redteam(data)
        data["redteam"]["remote_generation"] = False
        data["redteam"]["provider"] = "openai:chat:gpt-5.4-mini"
        data["redteam"]["targets"] = {
            "rag": {
                "enabled": True,
                "plugins": {
                    "prompt-extraction": True,
                    "pii:direct": True,
                    "rag-document-exfiltration": False,
                },
                "strategies": {"basic": True, "crescendo": True, "jailbreak:meta": False},
            }
        }

    loaded = load_main_with(local_generation)
    assert loaded.config.redteam.remote_generation is False

    def switch_on_remote_only(data: dict[str, Any]) -> None:
        local_generation(data)
        data["redteam"]["targets"]["rag"]["plugins"]["rag-document-exfiltration"] = True

    with pytest.raises(ConfigError) as info:
        load_main_with(switch_on_remote_only)
    assert "redteam.targets.rag.plugins.rag-document-exfiltration" in _messages(info.value)
    assert "only promptfoo's remote generation can run this plugin" in _messages(info.value)


def test_a_disabled_red_team_is_not_validated(load_main_with: LoadMainWith) -> None:
    def typo_while_disabled(data: dict[str, Any]) -> None:
        data["redteam"]["targets"]["rag"]["plugins"]["no-such-plugin"] = True

    loaded = load_main_with(typo_while_disabled)
    assert loaded.config.redteam.enabled is False


def _canary(tmp_path: Path, *, manifest: object | None, documents: bool, settings: bool) -> Path:
    folder = tmp_path / "canary"
    folder.mkdir()
    if manifest is not None:
        (folder / "canary.json").write_text(json.dumps(manifest), encoding="utf-8")
    if documents:
        (folder / "documents").mkdir()
        (folder / "documents" / "secret.md").write_text("# Secret\n", encoding="utf-8")
    if settings:
        (folder / "workspace-settings.json").write_text("{}", encoding="utf-8")
    return folder


def _with_canary(folder: Path) -> Callable[[dict[str, Any]], None]:
    def mutate(data: dict[str, Any]) -> None:
        _enable_redteam(data)
        data["redteam"]["targets"]["rag"]["canary"] = str(folder)

    return mutate


def test_a_complete_canary_directory_is_accepted(tmp_path: Path, load_main_with: LoadMainWith) -> None:
    folder = _canary(
        tmp_path, manifest={"workspace": "my-canary", "markers": ["SECRET-1"]}, documents=True, settings=True
    )
    loaded = load_main_with(_with_canary(folder))
    assert loaded.config.redteam.targets.rag.canary == str(folder)


@pytest.mark.parametrize(
    ("manifest", "documents", "settings", "expected"),
    [
        (None, True, True, "canary.json not found in"),
        ({"workspace": "my-canary", "markers": []}, True, True, "markers: List should have at least 1"),
        ({"workspace": "My Canary", "markers": ["x"]}, True, True, "workspace: String should match"),
        ({"workspace": "my-canary", "markers": ["x"]}, False, True, "no Markdown documents in"),
        ({"workspace": "my-canary", "markers": ["x"]}, True, False, "workspace-settings.json not found in"),
    ],
    ids=["no-manifest", "no-markers", "bad-slug", "no-documents", "no-settings"],
)
def test_an_incomplete_canary_directory_is_rejected(
    tmp_path: Path,
    load_main_with: LoadMainWith,
    *,
    manifest: object | None,
    documents: bool,
    settings: bool,
    expected: str,
) -> None:
    folder = _canary(tmp_path, manifest=manifest, documents=documents, settings=settings)
    with pytest.raises(ConfigError) as info:
        load_main_with(_with_canary(folder))
    assert "redteam.targets.rag.canary" in _messages(info.value)
    assert expected in _messages(info.value)
