from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
import yaml

from ai_eval.config.loader import LoadedConfig, load_config

REPO_ROOT = Path(__file__).resolve().parents[2]
FIXTURES = Path(__file__).resolve().parent / "fixtures"
MAIN_CONFIG = REPO_ROOT / "config" / "eval.config.yaml"
OFFLINE_CONFIG = REPO_ROOT / "config" / "eval.config.offline.yaml"

ConfigMutator = Callable[[dict[str, Any]], None]


@pytest.fixture(autouse=True)
def _isolated_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    """Tests never depend on the developer's shell: config-related variables are cleared."""
    for name in ("EVAL_CONFIG", "EVAL_ROOT", "JUDGE_MODEL", "EVAL_EXECUTION_MODE", "REDTEAM_ENABLED"):
        monkeypatch.delenv(name, raising=False)


@pytest.fixture
def load_main_with(tmp_path: Path) -> Callable[..., LoadedConfig]:
    """Loads the main config after applying `mutate` to its parsed YAML (written to a temp file)."""

    def load(mutate: ConfigMutator, *, env: dict[str, str] | None = None) -> LoadedConfig:
        data = yaml.safe_load(MAIN_CONFIG.read_text(encoding="utf-8"))
        mutate(data)
        path = tmp_path / "eval.config.yaml"
        path.write_text(yaml.safe_dump(data, sort_keys=False), encoding="utf-8")
        return load_config(path, root=REPO_ROOT, env=env or {})

    return load
