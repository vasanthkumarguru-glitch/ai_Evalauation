"""`ai-eval` command-line interface."""

from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Annotated, Literal

import typer

from ai_eval import __version__
from ai_eval.config.issues import ConfigError
from ai_eval.config.loader import LoadedConfig, load_config
from ai_eval.config.semantics import uses_judge
from ai_eval.metrics.catalog import APP_TYPES, CATALOG, AppType, specs_for
from ai_eval.metrics.docs import catalog_markdown
from ai_eval.paths import find_repo_root

app = typer.Typer(
    name="ai-eval",
    help="Validate eval configs, list metrics, serve the scoring API and batch-evaluate captures.",
    no_args_is_help=True,
    add_completion=False,
    pretty_exceptions_enable=False,
)

ConfigArg = Annotated[
    Path | None,
    typer.Argument(help="Config file. Default: $EVAL_CONFIG or config/eval.config.yaml.", show_default=False),
]


def _load_or_exit(config: Path | None, *, check_env: bool = False) -> LoadedConfig:
    try:
        return load_config(config, check_env=check_env)
    except ConfigError as exc:
        typer.echo(f"✗ {exc}", err=True)
        raise typer.Exit(code=1) from None


def _repo_path(path: Path) -> Path:
    """A path argument as the user meant it: absolute, relative to the working directory if that
    exists, else relative to the repository root (npm scripts run `ai-eval` from eval-engine/)."""
    if path.is_absolute() or path.exists():
        return path.resolve()
    return find_repo_root() / path


@app.command()
def version() -> None:
    """Print the ai-eval version."""
    typer.echo(__version__)


@app.command()
def validate(
    config: ConfigArg = None,
    check_env: Annotated[
        bool, typer.Option("--check-env", help="Also require the API-key variables to be set.")
    ] = False,
    quiet: Annotated[bool, typer.Option("--quiet", "-q", help="Print errors only.")] = False,
) -> None:
    """Validate a config and the datasets of its enabled applications. Exit code 1 when invalid."""
    loaded = _load_or_exit(config, check_env=check_env)
    if quiet:
        return
    cfg = loaded.config
    typer.echo(f"✓ {loaded.path} is valid")
    for app_type in APP_TYPES:
        app_cfg = cfg.application(app_type)
        if app_cfg is None or not app_cfg.enabled:
            typer.echo(f"  {app_type:<8} off")
            continue
        interfaces = "+".join(name for name in ("api", "ui") if getattr(app_cfg.interfaces, name))
        metrics = app_cfg.metrics.enabled_keys() + [m.name for m in app_cfg.custom_metrics if m.enabled]
        dataset = loaded.datasets.get(app_type)
        goldens = f"{len(dataset.goldens)} goldens" if dataset else "no dataset"
        typer.echo(f"  {app_type:<8} on   {interfaces:<6} {goldens:<12} metrics: {', '.join(metrics)}")
    redteam = cfg.redteam
    targets = [name for name in APP_TYPES if getattr(redteam.targets, name).enabled]
    typer.echo(f"  redteam  {'on   targets: ' + ', '.join(targets) if redteam.enabled else 'off'}")
    judge = f"{cfg.judge.provider}:{cfg.judge.model}" if uses_judge(cfg) else "not needed (no LLM metric)"
    typer.echo(f"  judge    {judge}   mode: {cfg.execution.mode}")
    for warning in loaded.warnings:
        typer.echo(f"  {warning.render(loaded.path)}")


@app.command()
def resolve(
    config: ConfigArg = None,
    output: Annotated[
        Path | None, typer.Option("--output", "-o", help="Write JSON here instead of stdout.")
    ] = None,
) -> None:
    """Print the validated config (defaults filled in) plus parsed datasets as JSON."""
    from ai_eval.resolve import resolved_json  # noqa: PLC0415 - keeps `validate` lean

    loaded = _load_or_exit(config)
    payload = json.dumps(resolved_json(loaded), indent=2, ensure_ascii=False)
    if output is None:
        sys.stdout.write(payload + "\n")
    else:
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(payload + "\n", encoding="utf-8")


@app.command("list-metrics")
def list_metrics(
    application: Annotated[
        str | None, typer.Option("--app", help="Only metrics for this application type.")
    ] = None,
    fmt: Annotated[str, typer.Option("--format", help="table, json or markdown.")] = "table",
    output: Annotated[Path | None, typer.Option("--output", "-o", help="Write to a file.")] = None,
    check: Annotated[bool, typer.Option("--check", help="Fail if --output is out of date.")] = False,
) -> None:
    """List the metric catalog: the level-2 options for each application type."""
    if application is not None and application not in APP_TYPES:
        raise typer.BadParameter(f"must be one of {', '.join(APP_TYPES)}", param_hint="--app")
    app_filter: AppType | None = application
    specs = specs_for(app_filter) if app_filter else list(CATALOG.values())
    if fmt == "json":
        text = json.dumps(
            [
                {
                    "key": s.key,
                    "deepeval_class": s.class_name,
                    "kind": s.kind.value,
                    "group": s.group,
                    "apps": sorted(s.apps),
                    "requires": sorted(f.value for f in s.requires),
                    "uses_judge": s.uses_judge,
                    "default_threshold": s.default_threshold,
                    "params": sorted(s.params.model_fields),
                    "required_params": list(s.required_params or s.one_of_params),
                }
                for s in specs
            ],
            indent=2,
        )
    elif fmt == "markdown":
        text = catalog_markdown()
    elif fmt == "table":
        rows = [
            f"{s.key:<30} {s.kind.value:<12} {'judge' if s.uses_judge else 'no-llm':<7} "
            f"{','.join(sorted(s.apps)):<20} {s.class_name}"
            for s in specs
        ]
        text = "\n".join([f"{'KEY':<30} {'KIND':<12} {'LLM':<7} {'APPS':<20} DEEPEVAL CLASS", *rows])
    else:
        raise typer.BadParameter("must be table, json or markdown", param_hint="--format")
    _emit(text + "\n", output, check)


def _emit(text: str, output: Path | None, check: bool) -> None:
    if output is None:
        sys.stdout.write(text)
        return
    target = output if output.is_absolute() else find_repo_root() / output
    if check:
        if not target.is_file() or target.read_text(encoding="utf-8") != text:
            typer.echo(f"✗ {target} is out of date; regenerate it without --check", err=True)
            raise typer.Exit(code=1)
        return
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(text, encoding="utf-8")
    typer.echo(f"wrote {target}")


@app.command("export-schema")
def export_schema(
    out_dir: Annotated[
        Path | None, typer.Option("--out-dir", help="Default: config/schema in the repository.")
    ] = None,
    check: Annotated[bool, typer.Option("--check", help="Fail if the committed schemas are stale.")] = False,
) -> None:
    """Write the JSON Schemas for the config, datasets and `resolve` output."""
    from ai_eval.schemas import SCHEMA_DIR, export_schemas  # noqa: PLC0415

    target = out_dir or find_repo_root() / SCHEMA_DIR
    stale = export_schemas(target, check=check)
    if check and stale:
        names = ", ".join(path.name for path in stale)
        typer.echo(f"✗ out of date: {names}. Run `ai-eval export-schema` and commit the result.", err=True)
        raise typer.Exit(code=1)
    verb: Literal["checked", "wrote"] = "checked" if check else "wrote"
    typer.echo(f"{verb} {target}" + (f" ({len(stale)} updated)" if stale and not check else ""))


@app.command()
def serve(
    config: ConfigArg = None,
    port: Annotated[int | None, typer.Option(help="Override execution.service.port.")] = None,
) -> None:
    """Start the local scoring service that Playwright posts answers to (loopback only)."""
    from ai_eval.engine import Engine  # noqa: PLC0415 - heavy imports only for this command
    from ai_eval.judges import JudgeError  # noqa: PLC0415
    from ai_eval.service import serve as run_service  # noqa: PLC0415

    loaded = _load_or_exit(config, check_env=True)
    engine = Engine(loaded)
    try:
        judge = engine.judge  # created now, so a bad judge setup fails before the first test
    except JudgeError as exc:
        typer.echo(f"✗ judge: {exc}", err=True)
        raise typer.Exit(code=1) from None
    service = loaded.config.execution.service
    chosen_port = port or service.port
    typer.echo(
        f"ai-eval scoring service on http://{service.host}:{chosen_port} "
        f"(config {loaded.path.name}, judge {judge.get_model_name() if judge else 'not needed'})"
    )
    run_service(engine, host=service.host, port=chosen_port)


@app.command()
def evaluate(
    captures: Annotated[
        Path, typer.Option("--captures", help="A capture directory (searched for *.jsonl) or one file.")
    ],
    config: ConfigArg = None,
    application: Annotated[
        list[str] | None, typer.Option("--app", help="Only these application types (repeatable).")
    ] = None,
    output: Annotated[Path, typer.Option("--output", "-o", help="Report directory.")] = Path(
        "reports/deepeval"
    ),
    html: Annotated[bool, typer.Option("--html/--no-html", help="Write DeepEval's HTML report.")] = True,
) -> None:
    """Re-score captured answers offline; no application is called. Exit code 1 when any metric fails."""
    from ai_eval.batch import CaptureError, capture_files, read_captures, run_batch  # noqa: PLC0415

    unknown = [name for name in application or [] if name not in APP_TYPES]
    if unknown:
        raise typer.BadParameter(f"unknown application type(s): {', '.join(unknown)}", param_hint="--app")
    loaded = _load_or_exit(config, check_env=True)
    try:
        records = read_captures(capture_files(_repo_path(captures)))
    except CaptureError as exc:
        typer.echo(f"✗ {exc}", err=True)
        raise typer.Exit(code=2) from None
    apps: list[AppType] = [name for name in APP_TYPES if name in (application or APP_TYPES)]
    report_dir = _repo_path(output)
    outcome = run_batch(loaded, records, output=report_dir, applications=apps, html=html)
    passed = sum(item.response.passed for item in outcome.scored)
    typer.echo(f"{passed}/{len(outcome.scored)} captured answers passed. Reports: {report_dir}")
    for entry in outcome.not_scored:
        typer.echo(f"  not scored: {entry}")
    raise typer.Exit(code=0 if outcome.passed else 1)


@app.command("judge-check")
def judge_check(config: ConfigArg = None) -> None:
    """Make one tiny call to the judge LLM so a bad key or model name fails before a full run."""
    from ai_eval.judges import build_judge  # noqa: PLC0415
    from ai_eval.judges import judge_check as check  # noqa: PLC0415

    loaded = _load_or_exit(config)
    judge_cfg = loaded.config.judge
    try:
        reply = check(build_judge(judge_cfg))
    except Exception as exc:  # any provider error is reported the same way
        typer.echo(f"✗ judge {judge_cfg.provider}:{judge_cfg.model}: {exc}", err=True)
        raise typer.Exit(code=1) from None
    typer.echo(f"✓ judge {judge_cfg.provider}:{judge_cfg.model} replied: {reply[:60]!r}")


def _load_dotenv() -> None:
    """Loads `<repo>/.env` like the TypeScript side does; variables already set take precedence."""
    from dotenv import load_dotenv  # noqa: PLC0415

    env_file = find_repo_root() / ".env"
    if env_file.is_file():
        load_dotenv(env_file, override=False)


def main() -> None:
    """Console-script entry point (tests invoke `app` directly, so they never read a developer's .env)."""
    _load_dotenv()
    app()
