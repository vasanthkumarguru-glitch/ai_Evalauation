"""`ai-eval` command-line interface. Subcommands are added per phase (validate, serve, evaluate, ...)."""

from __future__ import annotations

import typer

from ai_eval import __version__

app = typer.Typer(
    name="ai-eval",
    help="Validate eval configs, list metrics, serve the scoring API and batch-evaluate captures.",
    no_args_is_help=True,
    add_completion=False,
)


@app.callback()
def _root() -> None:
    """Keeps sub-command mode even while only one command is registered."""


@app.command()
def version() -> None:
    """Print the ai-eval version."""
    typer.echo(__version__)


def main() -> None:
    """Console-script entry point."""
    app()
