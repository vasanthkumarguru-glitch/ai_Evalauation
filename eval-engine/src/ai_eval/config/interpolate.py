"""`${VAR}` / `${VAR:-default}` / `${VAR-default}` interpolation for config values.

Rules (a small, documented subset of shell parameter expansion):
  * `${VAR}`           value of VAR; an error if VAR is unset.
  * `${VAR:-default}`  VAR if set and non-empty, else `default`.
  * `${VAR-default}`   VAR if set (even empty), else `default`.
  * `$$`               a literal `$` (so `$${VAR}` stays `${VAR}`).
  * Only string *values* are interpolated, never keys. Defaults cannot contain `}`; no nesting.
  * A value that is exactly one `${...}` expression is re-typed with YAML 1.1 scalar rules, so
    `"${RAG_ENABLED:-no}"` becomes `False` and `"${PORT:-8787}"` becomes `8787`. Anything that would
    parse as a mapping or a sequence stays a string.
  * Secrets are referenced by variable *name* (`*_env` fields) and are never interpolated: names that
    look like secrets (…KEY, …TOKEN, …SECRET, …PASSWORD) are rejected.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

import yaml

_EXPR = re.compile(r"\$\$|\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:-|-)([^}]*))?\}")
_SINGLE_EXPR = re.compile(r"\$\{[A-Za-z_][A-Za-z0-9_]*(?:(?::-|-)[^}]*)?\}")
_SECRET_NAME = re.compile(r"(?:^|_)(?:API_?KEY|KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIALS?)(?:$|_)", re.I)


@dataclass(frozen=True)
class InterpolationIssue:
    path: str
    message: str


def _retype(text: str) -> Any:
    """Re-types a fully-interpolated value with YAML 1.1 scalar rules. Only booleans (yes/no/true/
    false/on/off), numbers and null (empty, `null`, `~`) are converted; everything else stays a string."""
    if text.strip() in {"", "null", "Null", "NULL", "~"}:
        return None
    try:
        value = yaml.safe_load(text)
    except yaml.YAMLError:
        return text
    return value if isinstance(value, bool | int | float) else text


def interpolate_string(
    value: str, env: Mapping[str, str], *, path: str = "", issues: list[InterpolationIssue] | None = None
) -> Any:
    """Interpolates one string. Problems are appended to `issues` (or raised as ValueError)."""
    found: list[InterpolationIssue] = []

    def replace(match: re.Match[str]) -> str:
        if match.group(0) == "$$":
            return "$"
        name, operator, default = match.group(1), match.group(2), match.group(3)
        if _SECRET_NAME.search(name):
            found.append(
                InterpolationIssue(
                    path,
                    f"${{{name}}} looks like a secret; reference secrets by name with an '*_env' field "
                    "instead of interpolating them into the config",
                )
            )
            return ""
        current = env.get(name)
        if operator == ":-":
            return current if current else default
        if operator == "-":
            return current if current is not None else default
        if current is None:
            found.append(
                InterpolationIssue(
                    path, f"environment variable {name} is not set (use ${{{name}:-default}} to allow that)"
                )
            )
            return ""
        return current

    result = _EXPR.sub(replace, value)
    if found:
        if issues is None:
            raise ValueError("; ".join(f"{i.path}: {i.message}" for i in found))
        issues.extend(found)
    if _SINGLE_EXPR.fullmatch(value):
        return _retype(result)
    return result


def interpolate_tree(
    node: Any, env: Mapping[str, str], issues: list[InterpolationIssue], path: str = ""
) -> Any:
    """Recursively interpolates every string value of a parsed YAML document."""
    if isinstance(node, str):
        return interpolate_string(node, env, path=path or "<root>", issues=issues)
    if isinstance(node, dict):
        return {
            key: interpolate_tree(value, env, issues, f"{path}.{key}" if path else str(key))
            for key, value in node.items()
        }
    if isinstance(node, list):
        return [interpolate_tree(item, env, issues, f"{path}[{index}]") for index, item in enumerate(node)]
    return node
