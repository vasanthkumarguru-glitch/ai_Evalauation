"""Validation issues and the error raised for an invalid config."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

Level = Literal["error", "warning"]


@dataclass(frozen=True)
class Issue:
    level: Level
    path: str  # dotted config path, e.g. "applications.rag.metrics.faithfulness"
    message: str
    line: int | None = None  # 1-based line in the config file, when known

    def render(self, file: Path | None = None) -> str:
        where = self.path or "<root>"
        if file is not None and self.line is not None:
            where = f"{where} ({file.name}:{self.line})"
        return f"{self.level:<7} {where}: {self.message}"


@dataclass(eq=False)
class ConfigError(Exception):
    """The config (or a dataset it references) is invalid. `issues` holds every problem found."""

    path: Path
    issues: list[Issue] = field(default_factory=list)

    @property
    def errors(self) -> list[Issue]:
        return [issue for issue in self.issues if issue.level == "error"]

    def __str__(self) -> str:
        warnings = len(self.issues) - len(self.errors)
        header = f"{self.path} is invalid: {len(self.errors)} error(s), {warnings} warning(s)"
        return "\n".join([header, *(f"  {issue.render(self.path)}" for issue in self.issues)])
