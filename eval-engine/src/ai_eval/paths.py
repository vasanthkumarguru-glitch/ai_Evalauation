"""Repository-root discovery. Relative paths in config files are resolved against the repo root."""

from __future__ import annotations

import os
from pathlib import Path

_ROOT_MARKERS = ("package.json", ".git")


def find_repo_root(start: Path | None = None) -> Path:
    """Returns `$EVAL_ROOT` if set, else the nearest ancestor of `start` (default: cwd) that holds
    `package.json` or `.git`. Falls back to `start` itself when no marker is found."""
    override = os.environ.get("EVAL_ROOT")
    if override:
        return Path(override).resolve()
    origin = (start or Path.cwd()).resolve()
    for candidate in (origin, *origin.parents):
        if any((candidate / marker).exists() for marker in _ROOT_MARKERS):
            return candidate
    return origin


def resolve_from_root(path: str | Path, root: Path) -> Path:
    """Resolves `path` against `root` unless it is already absolute."""
    p = Path(path)
    return p if p.is_absolute() else (root / p).resolve()


DEFAULT_CONFIG = Path("config") / "eval.config.yaml"


def default_config_path(root: Path) -> Path:
    """`$EVAL_CONFIG` (repo-relative or absolute) or `config/eval.config.yaml`."""
    return resolve_from_root(os.environ.get("EVAL_CONFIG") or DEFAULT_CONFIG, root)
