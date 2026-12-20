"""Cross-field rules that need the catalog, the datasets or the filesystem.

Only *enabled* applications are checked: a disabled application costs nothing, not even validation
of its dataset. Every problem is collected (not just the first) so one run shows them all.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from pydantic import ValidationError

from ai_eval.config.adapters import AdapterCapabilities, capabilities, describe_field
from ai_eval.config.issues import Issue
from ai_eval.config.models import (
    ApplicationBase,
    CanaryManifest,
    ChatKitTarget,
    CustomMetric,
    EvalConfig,
    RedteamTarget,
)
from ai_eval.datasets import Dataset, Golden, load_dataset
from ai_eval.metrics.catalog import (
    CATALOG,
    GEVAL_MULTI_TURN_FIELDS,
    GEVAL_SINGLE_TURN_FIELDS,
    AppType,
    MetricKind,
    MetricSpec,
    TCField,
    geval_requires,
)
from ai_eval.paths import resolve_from_root

#: Judge providers that need an API key (Ollama runs locally; Bedrock uses the AWS credential chain).
_KEYED_PROVIDERS = {"openai", "azure_openai", "anthropic", "gemini"}
REDTEAM_CATALOG = Path("redteam") / "catalog" / "promptfoo.json"
#: Layout of a red-team canary directory (`redteam.targets.<app>.canary`).
CANARY_MANIFEST = "canary.json"
CANARY_DOCUMENTS = "documents"
CANARY_SETTINGS = "workspace-settings.json"


class _Collector:
    def __init__(self) -> None:
        self.issues: list[Issue] = []

    def error(self, path: str, message: str) -> None:
        self.issues.append(Issue("error", path, message))

    def warning(self, path: str, message: str) -> None:
        self.issues.append(Issue("warning", path, message))


def _ids(goldens: list[str], limit: int = 5) -> str:
    shown = ", ".join(goldens[:limit])
    return f"{shown}, …" if len(goldens) > limit else shown


def _is_empty(value: Any) -> bool:
    return value is None or (isinstance(value, str | list) and len(value) == 0)


def _check_dataset(app: AppType, cfg: ApplicationBase, root: Path, out: _Collector) -> Dataset | None:
    path = resolve_from_root(cfg.dataset, root)
    where = f"applications.{app}.dataset"
    if not path.is_file():
        out.error(where, f"dataset file not found: {cfg.dataset}")
        return None
    try:
        dataset = load_dataset(path)
    except ValidationError as exc:
        for err in exc.errors():
            loc = ".".join(str(part) for part in err["loc"])
            out.error(where, f"{cfg.dataset}: {loc}: {err['msg']}")
        return None
    except Exception as exc:  # YAML syntax errors and I/O problems are reported, not raised
        out.error(where, f"{cfg.dataset}: cannot be parsed: {exc}")
        return None
    if dataset.application != app:
        out.error(where, f"{cfg.dataset} is written for '{dataset.application}', not '{app}'")
    return dataset


def _check_golden_fields(
    key: str,
    required: frozenset[TCField],
    *,
    goldens: list[Golden],
    kind_word: str,
    dataset_name: str,
    path: str,
    out: _Collector,
) -> None:
    for tc_field in sorted(required - {TCField.INPUT}):
        lacking = [g.id for g in goldens if not g.provides(tc_field)]
        if len(lacking) == len(goldens):
            out.error(
                path,
                f"{key} needs '{tc_field.value}' in the goldens, but no {kind_word} golden in "
                f"{dataset_name} sets it",
            )
        elif lacking:
            out.warning(
                path,
                f"{len(lacking)} of {len(goldens)} {kind_word} goldens have no '{tc_field.value}'; "
                f"{key} will skip them ({_ids(lacking)})",
            )


def _check_metric(
    spec: MetricSpec,
    params: Any,
    *,
    app_cfg: ApplicationBase,
    caps: AdapterCapabilities,
    dataset: Dataset | None,
    path: str,
    out: _Collector,
) -> None:
    if spec.kind is MetricKind.TRACE:
        out.error(
            path,
            f"{spec.key} scores an agent trace (plan, steps, tool spans). Trace capture is on the roadmap "
            "(trace_source) but not available yet; disable this metric",
        )
        return
    for name in spec.required_params:
        if _is_empty(getattr(params, name)):
            out.error(f"{path}.params.{name}", f"required when {spec.key} is enabled")
    if spec.one_of_params and all(_is_empty(getattr(params, name)) for name in spec.one_of_params):
        out.error(f"{path}.params", f"set at least one of: {', '.join(spec.one_of_params)}")

    needed = set(spec.adapter_fields)
    if spec.kind is MetricKind.MULTI_TURN:
        needed.add(TCField.TURNS)
    for tc_field in sorted(needed - caps.fields):
        out.error(
            path,
            f"{spec.key} needs {describe_field(tc_field)}, which the '{app_cfg.target.adapter}' adapter "
            "does not capture",
        )

    if dataset is None:
        return
    multi = spec.kind is MetricKind.MULTI_TURN
    goldens = dataset.conversations if multi else dataset.single_turn
    kind_word = "conversation" if multi else "single-turn"
    if not goldens:
        out.error(path, f"{spec.key} scores {kind_word} goldens, but {app_cfg.dataset} has none")
        return
    _check_golden_fields(
        spec.key,
        spec.golden_fields,
        goldens=goldens,
        kind_word=kind_word,
        dataset_name=app_cfg.dataset,
        path=path,
        out=out,
    )


def _check_custom_metric(
    metric: CustomMetric,
    *,
    app_cfg: ApplicationBase,
    caps: AdapterCapabilities,
    dataset: Dataset | None,
    path: str,
    out: _Collector,
) -> None:
    multi = metric.type == "conversational_g_eval"
    allowed = GEVAL_MULTI_TURN_FIELDS if multi else GEVAL_SINGLE_TURN_FIELDS
    invalid = [name for name in metric.evaluation_params if name not in allowed]
    if invalid:
        out.error(
            f"{path}.evaluation_params",
            f"{', '.join(invalid)} cannot be used by {metric.type}; allowed: {', '.join(allowed)}",
        )
        return
    fields = geval_requires(list(metric.evaluation_params), multi_turn=multi)
    spec = MetricSpec(
        key=metric.name,
        class_name="ConversationalGEval" if multi else "GEval",
        kind=MetricKind.MULTI_TURN if multi else MetricKind.SINGLE_TURN,
        group="safety",
        apps=frozenset(),
        requires=fields,
        summary="custom",
    )
    _check_metric(spec, None, app_cfg=app_cfg, caps=caps, dataset=dataset, path=path, out=out)


def _check_application(app: AppType, cfg: ApplicationBase, root: Path, out: _Collector) -> Dataset | None:
    base = f"applications.{app}"
    caps = capabilities(cfg.target)

    if not (cfg.interfaces.api or cfg.interfaces.ui):
        out.error(f"{base}.interfaces", "enable at least one interface (api or ui)")
    if cfg.interfaces.ui and not caps.supports_ui:
        out.error(f"{base}.interfaces.ui", caps.ui_hint)
    if cfg.interfaces.ui and isinstance(cfg.target, ChatKitTarget) and cfg.target.ui_url is None:
        out.error(f"{base}.target.ui_url", "UI tests are enabled, so the UI base URL is required")
    if cfg.trace_source is not None:
        out.error(
            f"{base}.trace_source", "trace capture is on the roadmap and not implemented yet; remove it"
        )

    dataset = _check_dataset(app, cfg, root, out)

    toggles = cfg.metrics.toggles()
    enabled = [key for key, toggle in toggles.items() if toggle.enabled]
    custom = [metric for metric in cfg.custom_metrics if metric.enabled]
    if not enabled and not custom:
        out.error(
            f"{base}.metrics",
            "the application is enabled but none of its metrics are; enable at least one metric "
            "(level-2 flag) or set enabled: no",
        )
    for key in enabled:
        spec = CATALOG[key]
        params = toggles[key].params or spec.params()
        _check_metric(
            spec, params, app_cfg=cfg, caps=caps, dataset=dataset, path=f"{base}.metrics.{key}", out=out
        )

    names = [metric.name for metric in cfg.custom_metrics]
    for index, metric in enumerate(cfg.custom_metrics):
        path = f"{base}.custom_metrics[{index}]"
        if metric.name in CATALOG:
            out.error(f"{path}.name", f"'{metric.name}' is a built-in metric key; choose another name")
        elif names.count(metric.name) > 1:
            out.error(f"{path}.name", f"'{metric.name}' is used more than once")
        if metric.enabled:
            _check_custom_metric(metric, app_cfg=cfg, caps=caps, dataset=dataset, path=path, out=out)
    return dataset


def uses_judge(config: EvalConfig) -> bool:
    for cfg in config.enabled_applications().values():
        if any(CATALOG[key].uses_judge for key in cfg.metrics.enabled_keys()):
            return True
        if any(metric.enabled for metric in cfg.custom_metrics):
            return True
    return False


@dataclass(frozen=True)
class RedteamCatalog:
    """The promptfoo IDs a config may use, from `redteam/catalog/promptfoo.json`
    (written by `npm run redteam:catalog` from the installed promptfoo)."""

    plugins: frozenset[str]
    """Plugin IDs and plugin collections such as `harmful`."""
    frameworks: frozenset[str]
    """Framework IDs (`owasp:llm`), their sections (`owasp:llm:01`) and aliases (`toxicity`)."""
    strategies: frozenset[str]
    remote_only: frozenset[str]
    """Plugins, collections and strategies that only promptfoo's remote generation can run."""

    @classmethod
    def load(cls, root: Path) -> RedteamCatalog | None:
        path = root / REDTEAM_CATALOG
        if not path.is_file():
            return None
        data = json.loads(path.read_text(encoding="utf-8"))
        plugins: dict[str, dict[str, Any]] = {**data["plugins"], **data["plugin_collections"]}
        strategies: dict[str, dict[str, Any]] = data["strategies"]
        return cls(
            plugins=frozenset(plugins),
            frameworks=frozenset(data["frameworks"]),
            strategies=frozenset([*strategies, *data["strategy_collections"]]),
            remote_only=frozenset(
                key
                for entries in (plugins, strategies)
                for key, info in entries.items()
                if info.get("remote_only")
            ),
        )


def _suggest(name: str, choices: frozenset[str]) -> str:
    import difflib  # noqa: PLC0415 - only needed on the error path

    close = difflib.get_close_matches(name, sorted(choices), n=1)
    return f" — did you mean '{close[0]}'?" if close else ""


def _check_canary(
    path: str, directory: str, app_cfg: ApplicationBase | None, root: Path, out: _Collector
) -> None:
    if app_cfg is not None and app_cfg.target.adapter != "anythingllm":
        out.error(path, f"a canary workspace needs an AnythingLLM target, not '{app_cfg.target.adapter}'")
        return
    folder = resolve_from_root(directory, root)
    manifest = folder / CANARY_MANIFEST
    if not manifest.is_file():
        out.error(path, f"{CANARY_MANIFEST} not found in {directory}")
        return
    try:
        CanaryManifest.model_validate_json(manifest.read_text(encoding="utf-8"))
    except ValidationError as exc:
        for err in exc.errors():
            loc = ".".join(str(part) for part in err["loc"]) or "(root)"
            out.error(path, f"{directory}/{CANARY_MANIFEST}: {loc}: {err['msg']}")
    if not any((folder / CANARY_DOCUMENTS).glob("*.md")):
        out.error(path, f"no Markdown documents in {directory}/{CANARY_DOCUMENTS}")
    if not (folder / CANARY_SETTINGS).is_file():
        out.error(path, f"{CANARY_SETTINGS} not found in {directory}")


def _check_redteam(config: EvalConfig, root: Path, out: _Collector) -> None:
    redteam = config.redteam
    if not redteam.enabled:
        return
    targets: dict[AppType, RedteamTarget] = {
        "agentic": redteam.targets.agentic,
        "rag": redteam.targets.rag,
        "chatbot": redteam.targets.chatbot,
    }
    enabled = {app: target for app, target in targets.items() if target.enabled}
    if not enabled:
        out.error("redteam.targets", "red teaming is enabled but no target is; enable at least one")
    catalog = RedteamCatalog.load(root)
    if catalog is None:
        out.warning("redteam", f"{REDTEAM_CATALOG} not found; promptfoo IDs are not checked")
    allowed_hosts = {host.lower() for host in redteam.allowed_target_hosts}
    for app, target in enabled.items():
        base = f"redteam.targets.{app}"
        app_cfg = config.application(app)
        if app_cfg is None:
            out.error(base, f"needs applications.{app} (its target is reused for red teaming)")
        else:
            host = (urlparse(app_cfg.target.api_url).hostname or "").lower()
            if host not in allowed_hosts:
                out.error(
                    base,
                    f"target host '{host}' is not in redteam.allowed_target_hosts; only attack systems "
                    "you own or are authorised to test",
                )
        if not any(target.plugins.values()) and not any(target.frameworks.values()) and not target.policies:
            out.error(base, "enable at least one plugin, framework or policy")
        if target.canary is not None:
            _check_canary(f"{base}.canary", target.canary, app_cfg, root, out)
        if catalog is not None:
            _check_redteam_ids(base, target, catalog, remote_generation=redteam.remote_generation, out=out)


# Plugins that promptfoo skips, with only a warning, unless they get settings that these flags cannot
# give them. (A framework that includes one is fine: promptfoo skips that member and runs the rest.)
_PLUGINS_NEEDING_SETTINGS: dict[str, str] = {
    "policy": "write the rule under policies instead",
    "intent": "it needs the intents to test (config.intent), which these flags cannot pass",
    "indirect-prompt-injection": (
        "it injects through a prompt variable that holds untrusted content (indirectInjectionVar), and "
        "the framework's targets take only the user's message; a canary workspace with a planted "
        "instruction tests indirect injection instead"
    ),
    "rag-poisoning": "it needs the intended results of the poisoned documents (config.intendedResults)",
}


def _check_redteam_ids(
    base: str, target: RedteamTarget, catalog: RedteamCatalog, *, remote_generation: bool, out: _Collector
) -> None:
    for kind, noun, flags, known in (
        ("plugins", "plugin", target.plugins, catalog.plugins),
        ("strategies", "strategy", target.strategies, catalog.strategies),
        ("frameworks", "framework", target.frameworks, catalog.frameworks),
    ):
        for name, on in flags.items():
            where = f"{base}.{kind}.{name}"
            if name not in known:
                out.error(where, f"unknown promptfoo {noun}{_suggest(name, known)}")
            elif on and kind == "plugins" and name in _PLUGINS_NEEDING_SETTINGS:
                out.error(
                    where,
                    f"promptfoo would skip this plugin: {_PLUGINS_NEEDING_SETTINGS[name]}; switch it off",
                )
            elif on and not remote_generation and name in catalog.remote_only:
                out.error(
                    where,
                    f"only promptfoo's remote generation can run this {noun}; set "
                    "redteam.remote_generation: yes or switch it off",
                )


def validate_semantics(
    config: EvalConfig,
    root: Path,
    *,
    env: Mapping[str, str] | None = None,
    check_env: bool = False,
) -> tuple[list[Issue], dict[AppType, Dataset]]:
    """Returns all semantic issues plus the parsed datasets of enabled applications."""
    out = _Collector()
    datasets: dict[AppType, Dataset] = {}
    for app, cfg in config.enabled_applications().items():
        dataset = _check_application(app, cfg, root, out)
        if dataset is not None:
            datasets[app] = dataset

    if uses_judge(config) and config.judge.provider in _KEYED_PROVIDERS and not config.judge.api_key_env:
        out.error("judge.api_key_env", f"the {config.judge.provider} judge needs an API key variable")
    if config.judge.provider not in _KEYED_PROVIDERS and config.judge.api_key_env:
        out.error(
            "judge.api_key_env",
            f"the {config.judge.provider} judge takes no API key (it uses "
            f"{'the AWS credential chain' if config.judge.provider == 'bedrock' else 'a local server'}); "
            "remove api_key_env",
        )
    _check_redteam(config, root, out)

    if check_env:
        environment = env if env is not None else {}
        judge_key = config.judge.api_key_env
        judge_needed = uses_judge(config) and config.judge.provider in _KEYED_PROVIDERS
        if judge_needed and judge_key and not environment.get(judge_key):
            out.error("judge.api_key_env", f"environment variable {judge_key} is not set")
        for app, cfg in config.enabled_applications().items():
            key_env = getattr(cfg.target, "api_key_env", None)
            if key_env and not environment.get(key_env):
                out.warning(
                    f"applications.{app}.target.api_key_env",
                    f"environment variable {key_env} is not set (the setup project can create it)",
                )
    return out.issues, datasets
