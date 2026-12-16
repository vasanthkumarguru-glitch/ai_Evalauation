"""The exported JSON Schemas: current, valid, and in agreement with the Pydantic models."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
import yaml
from jsonschema import Draft202012Validator

from ai_eval.config import load_config
from ai_eval.resolve import resolved_json
from ai_eval.schemas import SCHEMA_DIR, build_schemas, export_schemas
from tests.conftest import FIXTURES, MAIN_CONFIG, OFFLINE_CONFIG, REPO_ROOT

SCHEMAS = REPO_ROOT / SCHEMA_DIR
DATASETS = sorted((REPO_ROOT / "datasets").rglob("*.yaml"))


def _validator(name: str) -> Draft202012Validator:
    schema = json.loads((SCHEMAS / name).read_text(encoding="utf-8"))
    return Draft202012Validator(schema)


def _errors(validator: Draft202012Validator, instance: Any) -> list[str]:
    return [f"{'/'.join(map(str, e.absolute_path))}: {e.message}" for e in validator.iter_errors(instance)]


def test_committed_schemas_are_current() -> None:
    stale = export_schemas(SCHEMAS, check=True)
    assert not stale, "run `npm run config:schema` (ai-eval export-schema) and commit the result"


@pytest.mark.parametrize("name", list(build_schemas()))
def test_schemas_are_valid_json_schema(name: str) -> None:
    Draft202012Validator.check_schema(build_schemas()[name])


@pytest.mark.parametrize(
    "path", [MAIN_CONFIG, OFFLINE_CONFIG, *sorted((FIXTURES / "valid").glob("*.yaml"))], ids=lambda p: p.name
)
def test_config_files_pass_the_editor_schema(path: Path) -> None:
    raw = yaml.safe_load(path.read_text(encoding="utf-8"))  # before interpolation, as an editor sees it
    assert _errors(_validator("eval-config.schema.json"), raw) == []


def test_editor_schema_flags_typos_and_bad_values() -> None:
    raw = yaml.safe_load((FIXTURES / "invalid" / "unknown_metric_typo.yaml").read_text(encoding="utf-8"))
    assert _errors(_validator("eval-config.schema.json"), raw)
    assert _errors(_validator("eval-config.schema.json"), {"execution": {"mode": "live"}})
    assert not _errors(_validator("eval-config.schema.json"), {"execution": {"mode": "${MODE:-inline}"}})


@pytest.mark.parametrize("path", DATASETS, ids=lambda p: p.name)
def test_datasets_pass_the_dataset_schema(path: Path) -> None:
    raw = yaml.safe_load(path.read_text(encoding="utf-8"))
    assert _errors(_validator("dataset.schema.json"), raw) == []


@pytest.mark.parametrize("path", [MAIN_CONFIG, OFFLINE_CONFIG], ids=lambda p: p.name)
def test_resolve_output_matches_its_schema(path: Path) -> None:
    payload = resolved_json(load_config(path, root=REPO_ROOT, env={}))
    assert _errors(_validator("resolved-run.schema.json"), payload) == []
    assert payload["schema_version"] == 1
