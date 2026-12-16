"""Loads `config/eval.config.yaml`: YAML 1.1 → `${VAR}` interpolation → Pydantic → semantic rules.

This is the only implementation of config loading. The TypeScript side obtains the fully resolved,
validated config (with defaults and datasets) from `ai-eval resolve`, so both languages always agree.
"""

from __future__ import annotations

import difflib
import os
from collections.abc import Mapping
from dataclasses import dataclass, field
from functools import cache
from pathlib import Path
from typing import Any

import yaml
from pydantic import ValidationError

from ai_eval.config.interpolate import interpolate_tree
from ai_eval.config.issues import ConfigError, Issue
from ai_eval.config.models import EvalConfig
from ai_eval.config.semantics import validate_semantics
from ai_eval.datasets import Dataset
from ai_eval.metrics.catalog import AppType
from ai_eval.paths import default_config_path, find_repo_root, resolve_from_root


@dataclass(frozen=True)
class LoadedConfig:
    config: EvalConfig
    path: Path
    root: Path
    datasets: dict[AppType, Dataset] = field(default_factory=dict)
    warnings: list[Issue] = field(default_factory=list)


# ── Line numbers ─────────────────────────────────────────────────────────────────────────────────


def _line_index(text: str) -> dict[str, int]:
    """Maps dotted config paths to the (1-based) line where their key or item starts."""
    index: dict[str, int] = {}
    try:
        root = yaml.compose(text, Loader=yaml.SafeLoader)
    except yaml.YAMLError:
        return index

    def walk(node: yaml.Node | None, path: str) -> None:
        if isinstance(node, yaml.MappingNode):
            for key_node, value_node in node.value:
                child = f"{path}.{key_node.value}" if path else str(key_node.value)
                index[child] = key_node.start_mark.line + 1
                walk(value_node, child)
        elif isinstance(node, yaml.SequenceNode):
            for position, item in enumerate(node.value):
                child = f"{path}[{position}]"
                index[child] = item.start_mark.line + 1
                walk(item, child)

    walk(root, "")
    return index


def _line_for(path: str, lines: Mapping[str, int]) -> int | None:
    candidate = path
    while candidate:
        if candidate in lines:
            return lines[candidate]
        cut = max(candidate.rfind("."), candidate.rfind("["))
        candidate = candidate[:cut] if cut > 0 else ""
    return None


# ── Pydantic errors → readable issues ────────────────────────────────────────────────────────────


@cache
def _schema() -> dict[str, Any]:
    return EvalConfig.model_json_schema()


def _deref(node: dict[str, Any], defs: dict[str, Any]) -> dict[str, Any]:
    while "$ref" in node:
        node = defs[node["$ref"].rsplit("/", 1)[-1]]
    return node


def _walk(loc: tuple[int | str, ...]) -> tuple[dict[str, Any] | None, list[str]]:
    """Follows an error location through the JSON Schema. Returns the schema node at `loc` and the
    display path (discriminator tags that Pydantic inserts into locations are dropped)."""
    schema = _schema()
    defs: dict[str, Any] = schema.get("$defs", {})
    node: dict[str, Any] | None = schema
    display: list[str] = []
    position = 0
    while position < len(loc) and node is not None:
        node = _deref(node, defs)
        part = loc[position]
        props = node.get("properties", {})
        if isinstance(part, str) and part in props:
            node = props[part]
            display.append(part)
            position += 1
        elif "oneOf" in node or "anyOf" in node:
            options = [_deref(o, defs) for o in node.get("oneOf", node.get("anyOf", []))]
            tag = node.get("discriminator", {}).get("propertyName")
            tagged = [o for o in options if tag and o.get("properties", {}).get(tag, {}).get("const") == part]
            if tagged:
                node = tagged[0]
                position += 1
                continue
            structured = [o for o in options if {"properties", "items", "additionalProperties"} & o.keys()]
            node = structured[0] if structured else None
        elif isinstance(part, int) and "items" in node:
            node = node["items"]
            display.append(f"[{part}]")
            position += 1
        elif isinstance(part, str) and isinstance(node.get("additionalProperties"), dict):
            node = node["additionalProperties"]
            display.append(part)
            position += 1
        else:
            node = None
    display.extend(f"[{p}]" if isinstance(p, int) else p for p in loc[position:])
    return (_deref(node, defs) if node is not None else None), display


def _dotted(parts: list[str]) -> str:
    return "".join(part if part.startswith("[") else f".{part}" for part in parts).lstrip(".")


def _issue_from(error: Any, lines: Mapping[str, int]) -> Issue:
    loc: tuple[int | str, ...] = tuple(error["loc"])
    kind = error["type"]
    if kind == "extra_forbidden":
        parent, display = _walk(loc[:-1])
        unknown = str(loc[-1])
        path = _dotted([*display, unknown])
        allowed = sorted((parent or {}).get("properties", {}))
        close = difflib.get_close_matches(unknown, allowed, n=1, cutoff=0.6)
        hint = (
            f" — did you mean '{close[0]}'?"
            if close
            else (f" (allowed: {', '.join(allowed)})" if allowed else "")
        )
        return Issue("error", path, f"unknown key '{unknown}'{hint}", _line_for(path, lines))
    _, display = _walk(loc)
    path = _dotted(display)
    if kind == "missing":
        message = "required key is missing"
    elif kind == "union_tag_invalid":
        message = f"{error['msg']}"
    else:
        message = error["msg"]
        if "input" in error and not isinstance(error["input"], dict | list):
            message = f"{message} (got {error['input']!r})"
    return Issue("error", path, message, _line_for(path, lines))


# ── Public API ───────────────────────────────────────────────────────────────────────────────────


def load_config(
    path: str | Path | None = None,
    *,
    root: Path | None = None,
    env: Mapping[str, str] | None = None,
    check_env: bool = False,
) -> LoadedConfig:
    """Loads and fully validates a config. Raises `ConfigError` listing every problem found."""
    environment: Mapping[str, str] = os.environ if env is None else env
    root = root or find_repo_root(Path(path).resolve().parent if path else None)
    if path is None:
        config_path = default_config_path(root)
    else:
        # A relative path is tried against the working directory first, then the repository root.
        given = Path(path)
        config_path = (
            given.resolve() if given.is_absolute() or given.exists() else resolve_from_root(given, root)
        )

    if not config_path.is_file():
        raise ConfigError(config_path, [Issue("error", "", f"config file not found: {config_path}")])
    text = config_path.read_text(encoding="utf-8")
    try:
        raw = yaml.safe_load(text)  # YAML 1.1: yes/no/on/off are booleans
    except yaml.YAMLError as exc:
        raise ConfigError(config_path, [Issue("error", "", f"invalid YAML: {exc}")]) from None
    if not isinstance(raw, dict):
        raise ConfigError(config_path, [Issue("error", "", "the config must be a YAML mapping")])

    lines = _line_index(text)
    interpolation_issues: list[Any] = []
    data = interpolate_tree(raw, environment, interpolation_issues)
    if interpolation_issues:
        raise ConfigError(
            config_path,
            [Issue("error", i.path, i.message, _line_for(i.path, lines)) for i in interpolation_issues],
        )

    try:
        config = EvalConfig.model_validate(data)
    except ValidationError as exc:
        raise ConfigError(config_path, [_issue_from(e, lines) for e in exc.errors()]) from None

    issues, datasets = validate_semantics(config, root, env=environment, check_env=check_env)
    issues = [Issue(i.level, i.path, i.message, _line_for(i.path, lines)) for i in issues]
    if any(issue.level == "error" for issue in issues):
        raise ConfigError(config_path, issues)
    return LoadedConfig(config=config, path=config_path, root=root, datasets=datasets, warnings=issues)
