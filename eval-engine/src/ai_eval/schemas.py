"""JSON Schema export (config/schema/). CI fails when the committed files are out of date.

* eval-config.schema.json   validation schema of the config: editor autocomplete and inline errors.
                            Constrained scalars also accept a `${VAR:-default}` expression, because
                            the file is validated before interpolation in the editor.
* dataset.schema.json       validation schema of goldens files (`owner`/`source` may come from the
                            file's `defaults`, so they are not required per golden here).
* resolved-run.schema.json  serialization schema of `ai-eval resolve` output: generates the TypeScript
                            types and lets the TypeScript side check the contract with Ajv.
* eval-api.schema.json      the scoring service contract (requests, responses, capture lines, health):
                            generates `e2e/support/eval-api.types.ts`.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from ai_eval.config.models import EvalConfig
from ai_eval.contract import EvalApiContract
from ai_eval.datasets import Dataset
from ai_eval.resolve import ResolvedRun

DRAFT = "https://json-schema.org/draft/2020-12/schema"
SCHEMA_DIR = Path("config") / "schema"

INTERPOLATION_SCHEMA: dict[str, Any] = {
    "type": "string",
    "pattern": r"\$\{[A-Za-z_][A-Za-z0-9_]*(?:(?::-|-)[^}]*)?\}",
    "description": "Filled from the environment: ${VAR}, ${VAR:-default} or ${VAR-default}.",
}
_SCHEMA_MAPS = ("properties", "$defs", "patternProperties")
_META_KEYS = ("title", "description", "default", "examples")


def _strip_discriminators(node: Any) -> Any:
    """Drops OpenAPI-style `discriminator` hints; the `oneOf` + `const` tags already validate."""
    if isinstance(node, dict):
        return {k: _strip_discriminators(v) for k, v in node.items() if k != "discriminator"}
    if isinstance(node, list):
        return [_strip_discriminators(item) for item in node]
    return node


def _allow_interpolation(node: Any) -> Any:
    """Lets every constrained scalar (boolean, number, enum, string with a pattern) also be an
    interpolation expression. Discriminator tags (`const` strings) are left alone."""
    if isinstance(node, list):
        return [_allow_interpolation(item) for item in node]
    if not isinstance(node, dict):
        return node
    result: dict[str, Any] = {}
    for key, value in node.items():
        if key in _SCHEMA_MAPS and isinstance(value, dict):
            result[key] = {name: _allow_interpolation(schema) for name, schema in value.items()}
        else:
            result[key] = _allow_interpolation(value)
    kind = result.get("type")
    constrained = (
        kind in {"boolean", "integer", "number"}
        or "enum" in result
        or (kind == "string" and "pattern" in result)
    )
    if not constrained:
        return result
    meta = {key: result.pop(key) for key in _META_KEYS if key in result}
    return {**meta, "anyOf": [result, INTERPOLATION_SCHEMA]}


def _relax_golden_defaults(schema: dict[str, Any]) -> dict[str, Any]:
    golden = schema["$defs"]["Golden"]
    golden["required"] = [name for name in golden.get("required", []) if name not in {"owner", "source"}]
    if not golden["required"]:
        del golden["required"]
    return schema


def build_schemas() -> dict[str, dict[str, Any]]:
    config = _allow_interpolation(EvalConfig.model_json_schema(mode="validation"))
    dataset = _relax_golden_defaults(Dataset.model_json_schema(mode="validation"))
    resolved = _strip_discriminators(ResolvedRun.model_json_schema(mode="serialization"))
    api = _strip_discriminators(EvalApiContract.model_json_schema(mode="serialization"))
    return {
        "eval-config.schema.json": {"$schema": DRAFT, **config, "title": "AI evaluation config"},
        "dataset.schema.json": {"$schema": DRAFT, **dataset, "title": "Golden dataset"},
        "resolved-run.schema.json": {"$schema": DRAFT, **resolved, "title": "ResolvedRun"},
        "eval-api.schema.json": {"$schema": DRAFT, **api, "title": "EvalApiContract"},
    }


def render(schema: dict[str, Any]) -> str:
    return json.dumps(schema, indent=2, ensure_ascii=False) + "\n"


def export_schemas(out_dir: Path, *, check: bool = False) -> list[Path]:
    """Writes the schemas (or, with `check`, returns the files that differ without writing)."""
    stale: list[Path] = []
    for name, schema in build_schemas().items():
        target = out_dir / name
        content = render(schema)
        if target.is_file() and target.read_text(encoding="utf-8") == content:
            continue
        stale.append(target)
        if not check:
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")
    return stale
