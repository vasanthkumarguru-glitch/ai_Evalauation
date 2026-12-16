"""Shared Pydantic base model for config and dataset files."""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict


class StrictModel(BaseModel):
    """Rejects unknown keys (typos fail loudly), is immutable once loaded, and exports a serialization
    schema in which every defaulted field is required (so generated TypeScript types are exact)."""

    model_config = ConfigDict(
        extra="forbid",
        frozen=True,
        str_strip_whitespace=True,
        json_schema_serialization_defaults_required=True,
    )
