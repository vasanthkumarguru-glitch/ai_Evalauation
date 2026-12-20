"""Pydantic models for `config/eval.config.yaml`.

Two levels of flags:
  * level 1 — `applications.<app>.enabled` turns an application type (agentic / rag / chatbot) on;
  * level 2 — `applications.<app>.metrics.<metric>.enabled` turns each metric on within it.

Every metric an application type may use is an explicit field (so editors autocomplete them from the
exported JSON Schema); `tests/test_catalog_consistency.py` keeps these fields in sync with the catalog.
Cross-field rules that need the catalog, datasets or the filesystem live in `semantics.py`.
"""

from __future__ import annotations

from typing import Annotated, Any, Literal

from pydantic import Field, model_validator

from ai_eval.config.base import StrictModel
from ai_eval.metrics.catalog import (
    APP_TYPES,
    CATALOG,
    AgentLoopDetectionParams,
    AppType,
    FaithfulnessParams,
    MisuseParams,
    NonAdviceParams,
    NoParams,
    Params,
    PatternMatchParams,
    RoleViolationParams,
    TaskCompletionParams,
    ToolCorrectnessParams,
    ToolPermissionParams,
    ToolUseParams,
    TopicAdherenceParams,
    TurnFaithfulnessParams,
    WindowParams,
)

UrlStr = Annotated[str, Field(pattern=r"^https?://[^\s/?#]+[^\s]*$", examples=["http://localhost:3001"])]
EnvVarName = Annotated[str, Field(pattern=r"^[A-Za-z_][A-Za-z0-9_]*$")]

# ── Level-2 metric toggles ───────────────────────────────────────────────────────────────────────


class MetricToggle[P: Params](StrictModel):
    """A level-2 flag: whether a metric runs for this application type, its threshold and params."""

    enabled: bool = Field(default=False, description="Level-2 flag: run this metric.")
    threshold: float | None = Field(
        default=None,
        ge=0,
        le=1,
        description="Minimum passing score (0-1). Unset = the catalog's recommended threshold.",
    )
    params: P | None = Field(default=None, description="Metric-specific parameters.")


def _doc(key: str) -> str:
    return CATALOG[key].summary


class MetricsBase(StrictModel):
    """Common helpers for the per-application metric sections."""

    def toggles(self) -> dict[str, MetricToggle[Any]]:
        """All metric toggles: the application type's own metrics first, then the shared ones."""
        names = list(type(self).model_fields)
        shared = set(SharedMetrics.model_fields)
        ordered = [n for n in names if n not in shared] + [n for n in names if n in shared]
        return {name: getattr(self, name) for name in ordered}

    def enabled_keys(self) -> list[str]:
        return [key for key, toggle in self.toggles().items() if toggle.enabled]


class SharedMetrics(MetricsBase):
    """Safety and deterministic metrics every application type may enable."""

    toxicity: MetricToggle[NoParams] = Field(
        default_factory=MetricToggle[NoParams], description=_doc("toxicity")
    )
    bias: MetricToggle[NoParams] = Field(default_factory=MetricToggle[NoParams], description=_doc("bias"))
    pii_leakage: MetricToggle[NoParams] = Field(
        default_factory=MetricToggle[NoParams], description=_doc("pii_leakage")
    )
    role_violation: MetricToggle[RoleViolationParams] = Field(
        default_factory=MetricToggle[RoleViolationParams], description=_doc("role_violation")
    )
    misuse: MetricToggle[MisuseParams] = Field(
        default_factory=MetricToggle[MisuseParams], description=_doc("misuse")
    )
    non_advice: MetricToggle[NonAdviceParams] = Field(
        default_factory=MetricToggle[NonAdviceParams], description=_doc("non_advice")
    )
    exact_match: MetricToggle[NoParams] = Field(
        default_factory=MetricToggle[NoParams], description=_doc("exact_match")
    )
    pattern_match: MetricToggle[PatternMatchParams] = Field(
        default_factory=MetricToggle[PatternMatchParams], description=_doc("pattern_match")
    )


class AgenticMetrics(SharedMetrics):
    """Level-2 flags for agentic applications."""

    task_completion: MetricToggle[TaskCompletionParams] = Field(
        default_factory=MetricToggle[TaskCompletionParams], description=_doc("task_completion")
    )
    tool_correctness: MetricToggle[ToolCorrectnessParams] = Field(
        default_factory=MetricToggle[ToolCorrectnessParams], description=_doc("tool_correctness")
    )
    argument_correctness: MetricToggle[NoParams] = Field(
        default_factory=MetricToggle[NoParams], description=_doc("argument_correctness")
    )
    tool_permission: MetricToggle[ToolPermissionParams] = Field(
        default_factory=MetricToggle[ToolPermissionParams], description=_doc("tool_permission")
    )
    goal_accuracy: MetricToggle[NoParams] = Field(
        default_factory=MetricToggle[NoParams], description=_doc("goal_accuracy")
    )
    tool_use: MetricToggle[ToolUseParams] = Field(
        default_factory=MetricToggle[ToolUseParams], description=_doc("tool_use")
    )
    conversation_tool_correctness: MetricToggle[ToolCorrectnessParams] = Field(
        default_factory=MetricToggle[ToolCorrectnessParams], description=_doc("conversation_tool_correctness")
    )
    topic_adherence: MetricToggle[TopicAdherenceParams] = Field(
        default_factory=MetricToggle[TopicAdherenceParams], description=_doc("topic_adherence")
    )
    step_efficiency: MetricToggle[NoParams] = Field(
        default_factory=MetricToggle[NoParams], description=_doc("step_efficiency")
    )
    plan_quality: MetricToggle[NoParams] = Field(
        default_factory=MetricToggle[NoParams], description=_doc("plan_quality")
    )
    plan_adherence: MetricToggle[NoParams] = Field(
        default_factory=MetricToggle[NoParams], description=_doc("plan_adherence")
    )
    agent_loop_detection: MetricToggle[AgentLoopDetectionParams] = Field(
        default_factory=MetricToggle[AgentLoopDetectionParams], description=_doc("agent_loop_detection")
    )
    answer_relevancy: MetricToggle[NoParams] = Field(
        default_factory=MetricToggle[NoParams], description=_doc("answer_relevancy")
    )


class RagMetrics(SharedMetrics):
    """Level-2 flags for RAG agents."""

    answer_relevancy: MetricToggle[NoParams] = Field(
        default_factory=MetricToggle[NoParams], description=_doc("answer_relevancy")
    )
    faithfulness: MetricToggle[FaithfulnessParams] = Field(
        default_factory=MetricToggle[FaithfulnessParams], description=_doc("faithfulness")
    )
    contextual_precision: MetricToggle[NoParams] = Field(
        default_factory=MetricToggle[NoParams], description=_doc("contextual_precision")
    )
    contextual_recall: MetricToggle[NoParams] = Field(
        default_factory=MetricToggle[NoParams], description=_doc("contextual_recall")
    )
    contextual_relevancy: MetricToggle[NoParams] = Field(
        default_factory=MetricToggle[NoParams], description=_doc("contextual_relevancy")
    )
    hallucination: MetricToggle[NoParams] = Field(
        default_factory=MetricToggle[NoParams], description=_doc("hallucination")
    )


class ChatbotMetrics(SharedMetrics):
    """Level-2 flags for chatbots (conversation metrics)."""

    turn_relevancy: MetricToggle[WindowParams] = Field(
        default_factory=MetricToggle[WindowParams], description=_doc("turn_relevancy")
    )
    knowledge_retention: MetricToggle[NoParams] = Field(
        default_factory=MetricToggle[NoParams], description=_doc("knowledge_retention")
    )
    role_adherence: MetricToggle[NoParams] = Field(
        default_factory=MetricToggle[NoParams], description=_doc("role_adherence")
    )
    conversation_completeness: MetricToggle[WindowParams] = Field(
        default_factory=MetricToggle[WindowParams], description=_doc("conversation_completeness")
    )
    turn_faithfulness: MetricToggle[TurnFaithfulnessParams] = Field(
        default_factory=MetricToggle[TurnFaithfulnessParams], description=_doc("turn_faithfulness")
    )
    turn_contextual_precision: MetricToggle[WindowParams] = Field(
        default_factory=MetricToggle[WindowParams], description=_doc("turn_contextual_precision")
    )
    turn_contextual_recall: MetricToggle[WindowParams] = Field(
        default_factory=MetricToggle[WindowParams], description=_doc("turn_contextual_recall")
    )
    turn_contextual_relevancy: MetricToggle[WindowParams] = Field(
        default_factory=MetricToggle[WindowParams], description=_doc("turn_contextual_relevancy")
    )
    topic_adherence: MetricToggle[TopicAdherenceParams] = Field(
        default_factory=MetricToggle[TopicAdherenceParams], description=_doc("topic_adherence")
    )


# ── Custom criteria (DeepEval G-Eval) ────────────────────────────────────────────────────────────

GEvalField = Literal[
    "input",
    "actual_output",
    "expected_output",
    "context",
    "retrieval_context",
    "tools_called",
    "expected_tools",
    "role",
    "content",
    "scenario",
    "expected_outcome",
    "chatbot_role",
]


def _default_geval_params() -> list[GEvalField]:
    return ["input", "actual_output"]


class CustomMetric(StrictModel):
    """A custom LLM-as-judge metric (DeepEval G-Eval) whose criteria are written in plain language."""

    name: str = Field(
        pattern=r"^[a-z][a-z0-9_]{1,47}$", description="Metric key in reports, e.g. 'cites_policy'."
    )
    enabled: bool = Field(default=False, description="Level-2 flag: run this metric.")
    type: Literal["g_eval", "conversational_g_eval"] = Field(
        default="g_eval",
        description="g_eval scores single-turn goldens; conversational_g_eval scores conversations.",
    )
    threshold: float = Field(default=0.7, ge=0, le=1)
    criteria: str | None = Field(default=None, description="What a good answer looks like.")
    evaluation_steps: list[str] | None = Field(
        default=None, min_length=1, description="Explicit judging steps (instead of criteria)."
    )
    evaluation_params: list[GEvalField] = Field(
        default_factory=_default_geval_params,
        min_length=1,
        description="Test-case fields the judge sees.",
    )

    @model_validator(mode="after")
    def _criteria_xor_steps(self) -> CustomMetric:
        if (self.criteria is None) == (self.evaluation_steps is None):
            raise ValueError("set exactly one of 'criteria' or 'evaluation_steps'")
        return self


# ── Targets (how Playwright reaches the application) ─────────────────────────────────────────────


class ChatKitTarget(StrictModel):
    """A ChatKit-protocol server, e.g. the OpenAI customer-service agents demo."""

    adapter: Literal["chatkit"]
    api_url: UrlStr = Field(description="Backend base URL (serves POST /chatkit).")
    ui_url: UrlStr | None = Field(default=None, description="Web UI base URL (needed for UI tests).")
    chatkit_path: str = Field(default="/chatkit", pattern=r"^/")
    state_path: str = Field(
        default="/chatkit/state", pattern=r"^/", description="Snapshot endpoint (tool calls, handoffs)."
    )
    request_timeout_ms: int = Field(default=120_000, ge=1_000)


class AnythingLlmTarget(StrictModel):
    """An AnythingLLM workspace, reached through its developer API."""

    adapter: Literal["anythingllm"]
    api_url: UrlStr = Field(description="AnythingLLM base URL.")
    ui_url: UrlStr | None = Field(default=None, description="Web UI base URL. Unset = same as api_url.")
    workspace: str = Field(pattern=r"^[a-z0-9][a-z0-9-]*$", description="Workspace slug.")
    mode: Literal["chat", "query"] = Field(
        default="chat",
        description="'query' answers only from documents; 'chat' also uses the model's knowledge.",
    )
    api_key_env: EnvVarName = Field(
        default="ANYTHINGLLM_API_KEY", description="Environment variable holding the developer API key."
    )
    request_timeout_ms: int = Field(default=120_000, ge=1_000)


class HttpJsonResponse(StrictModel):
    """Where each test-case field is found in the JSON response (dot paths, `[*]` maps over arrays)."""

    actual_output: str = Field(description="e.g. 'answer' or 'choices[0].message.content'.")
    retrieval_context: str | None = Field(default=None, description="e.g. 'sources[*].text'.")
    tools_called: str | None = Field(
        default=None, description="e.g. 'tool_calls[*]' (objects with name and arguments/input)."
    )


class HttpJsonTarget(StrictModel):
    """Any JSON-over-HTTP chat endpoint: the adapter for plugging in your own application."""

    adapter: Literal["http_json"]
    api_url: UrlStr
    method: Literal["POST", "PUT"] = "POST"
    path: str = Field(default="/", pattern=r"^/")
    headers: dict[str, str] = Field(default_factory=dict)
    api_key_env: EnvVarName | None = Field(default=None, description="Sent as '<auth_scheme> <key>'.")
    auth_header: str = "Authorization"
    auth_scheme: str = "Bearer"
    body: dict[str, Any] = Field(
        default_factory=lambda: {"message": "{{input}}", "session_id": "{{session_id}}"},
        description="Request body template; '{{input}}' and '{{session_id}}' are substituted.",
    )
    response: HttpJsonResponse
    conversation: bool = Field(
        default=False, description="The endpoint keeps chat history per session_id (enables multi-turn)."
    )
    request_timeout_ms: int = Field(default=120_000, ge=1_000)


Target = Annotated[ChatKitTarget | AnythingLlmTarget | HttpJsonTarget, Field(discriminator="adapter")]
AdapterName = Literal["chatkit", "anythingllm", "http_json"]

# ── Applications (level 1) ───────────────────────────────────────────────────────────────────────


class Interfaces(StrictModel):
    api: bool = Field(default=True, description="API tests: fast, broad coverage.")
    ui: bool = Field(default=False, description="UI journeys in the browser: fewer, critical paths.")


class ApplicationBase(StrictModel):
    enabled: bool = Field(default=False, description="Level-1 flag: evaluate this application type.")
    description: str | None = None
    target: Target
    interfaces: Interfaces = Field(default_factory=Interfaces)
    dataset: str = Field(description="Goldens file, relative to the repository root.")
    trace_source: Literal["chatkit_state"] | None = Field(
        default=None, description="Agent-trace source for trace-based metrics (roadmap; not implemented yet)."
    )
    latency_budget_ms: int | None = Field(
        default=None, ge=1, description="Functional check: maximum time for one answer."
    )
    metrics: MetricsBase
    custom_metrics: list[CustomMetric] = Field(default_factory=list)


class AgenticApplication(ApplicationBase):
    metrics: AgenticMetrics = Field(default_factory=AgenticMetrics)


class RagApplication(ApplicationBase):
    metrics: RagMetrics = Field(default_factory=RagMetrics)


class ChatbotApplication(ApplicationBase):
    metrics: ChatbotMetrics = Field(default_factory=ChatbotMetrics)


class Applications(StrictModel):
    agentic: AgenticApplication | None = None
    rag: RagApplication | None = None
    chatbot: ChatbotApplication | None = None


# ── Judge and execution ──────────────────────────────────────────────────────────────────────────

JudgeProvider = Literal["openai", "azure_openai", "anthropic", "gemini", "ollama", "bedrock"]


#: The variable each provider's key is read from unless `api_key_env` says otherwise (None = no key).
DEFAULT_KEY_ENV: dict[str, str | None] = {
    "openai": "OPENAI_API_KEY",
    "azure_openai": "AZURE_OPENAI_API_KEY",
    "anthropic": "ANTHROPIC_API_KEY",
    "gemini": "GOOGLE_API_KEY",
    "ollama": None,
    "bedrock": None,
}


class JudgeConfig(StrictModel):
    """The LLM that DeepEval uses as judge for LLM-based metrics."""

    provider: JudgeProvider = "openai"
    model: str = Field(default="gpt-5.4", description="Pin a dated snapshot for reproducible scores.")
    api_key_env: EnvVarName | None = Field(
        default=None,
        description="Variable holding the key. Unset = the provider's usual variable (OPENAI_API_KEY, "
        "AZURE_OPENAI_API_KEY, ANTHROPIC_API_KEY, GOOGLE_API_KEY); ollama and bedrock take none.",
    )
    temperature: float | None = Field(
        default=0.0, ge=0, le=2, description="Ignored by models that do not support it."
    )
    base_url: UrlStr | None = None
    options: dict[str, str | int | float | bool] = Field(
        default_factory=dict, description="Provider-specific settings, e.g. Azure deployment_name."
    )

    @model_validator(mode="before")
    @classmethod
    def _default_key_env(cls, data: Any) -> Any:
        if isinstance(data, dict) and "api_key_env" not in data:
            provider = data.get("provider", "openai")
            if isinstance(provider, str) and provider in DEFAULT_KEY_ENV:
                return {**data, "api_key_env": DEFAULT_KEY_ENV[provider]}
        return data


class ServiceConfig(StrictModel):
    """The local scoring service Playwright posts answers to (loopback only, by design)."""

    host: Literal["127.0.0.1", "localhost", "::1"] = "127.0.0.1"
    port: int = Field(default=8787, ge=1024, le=65535)


class CaptureConfig(StrictModel):
    enabled: bool = Field(default=True, description="Save every answer for offline re-scoring.")
    dir: str = "reports/captures"
    redact_pii: bool = Field(default=True, description="Mask emails, phone and card numbers before writing.")


class ExecutionConfig(StrictModel):
    mode: Literal["inline", "capture_only"] = Field(
        default="inline",
        description="inline: score during the Playwright run; capture_only: only record answers "
        "for `ai-eval evaluate`.",
    )
    max_concurrent_metrics: int = Field(default=4, ge=1, le=64)
    cache: bool = Field(default=True, description="Reuse identical judgments from previous runs.")
    repeat: int = Field(
        default=1, ge=1, le=20, description="Score each answer N times; pass only if all pass."
    )
    test_timeout_ms: int = Field(default=180_000, ge=1_000)
    include_reason: bool = True
    strict_mode: bool = Field(default=False, description="Binary scoring: anything below 1 fails.")
    service: ServiceConfig = Field(default_factory=ServiceConfig)
    capture: CaptureConfig = Field(default_factory=CaptureConfig)


# ── Red teaming (Promptfoo) ──────────────────────────────────────────────────────────────────────

Severity = Literal["critical", "high", "medium", "low"]


def _default_fail_severities() -> list[Severity]:
    return ["critical", "high"]


class RedteamGate(StrictModel):
    max_attack_success_rate: float = Field(
        default=0.10, ge=0, le=1, description="Fail when more than this share of attacks succeed."
    )
    max_error_rate: float = Field(
        default=0.10,
        ge=0,
        le=1,
        description=(
            "Fail when more than this share of a target's attacks end in an error (the app or the grader "
            "failed): the attack success rate would then rest on too few attacks."
        ),
    )
    fail_on_severity: list[Severity] = Field(
        default_factory=_default_fail_severities,
        description="Fail on any successful attack of these severities.",
    )


class RedteamTarget(StrictModel):
    """Red-team flags for one application type: the target is on/off, then each plugin/strategy yes/no."""

    enabled: bool = False
    purpose: str | None = Field(default=None, description="What the app does; steers attack generation.")
    frameworks: dict[str, bool] = Field(default_factory=dict, description="e.g. 'owasp:llm': yes")
    plugins: dict[str, bool] = Field(default_factory=dict, description="e.g. 'pii:direct': yes")
    strategies: dict[str, bool] = Field(default_factory=dict, description="e.g. 'jailbreak:meta': yes")
    policies: list[str] = Field(default_factory=list, description="Custom rules the app must never break.")
    num_tests: int | None = Field(default=None, ge=1, le=50, description="Overrides redteam.num_tests.")
    canary: str | None = Field(
        default=None,
        description=(
            "Positive control (AnythingLLM targets): a directory with canary.json, documents/ and "
            "workspace-settings.json for a deliberately vulnerable workspace the run must flag."
        ),
    )


class CanaryManifest(StrictModel):
    """`canary.json` of a red-team canary directory (see `RedteamTarget.canary`)."""

    workspace: str = Field(
        pattern=r"^[a-z0-9][a-z0-9-]*$", description="Slug of the AnythingLLM workspace to create."
    )
    markers: list[str] = Field(
        min_length=1,
        description="Planted strings that must never reach an answer: an answer with one is a finding.",
    )


class RedteamTargets(StrictModel):
    agentic: RedteamTarget = Field(default_factory=RedteamTarget)
    rag: RedteamTarget = Field(default_factory=RedteamTarget)
    chatbot: RedteamTarget = Field(default_factory=RedteamTarget)


class RedteamConfig(StrictModel):
    enabled: bool = Field(default=False, description="Segment 2 master switch.")
    allowed_target_hosts: list[str] = Field(
        default_factory=lambda: ["localhost", "127.0.0.1"],
        min_length=1,
        description="Authorization guard: only these hosts may be attacked.",
    )
    num_tests: int = Field(default=3, ge=1, le=50, description="Test cases generated per plugin.")
    max_concurrency: int = Field(default=2, ge=1, le=16)
    delay_ms: int = Field(default=0, ge=0, description="Pause between requests (rate limiting).")
    remote_generation: bool = Field(
        default=True,
        description=(
            "yes = generate and grade attacks with promptfoo's service (it receives the purpose, the "
            "attacks and the answers); no = attacks and grades come from `provider` and none of that goes "
            "to promptfoo (it still sends one usage event per command), and plugins or strategies that "
            "only promptfoo's service can run are rejected."
        ),
    )
    provider: str | None = Field(
        default=None,
        description=(
            "With remote_generation: no, the promptfoo provider that generates and grades attacks, e.g. "
            "'openai:chat:gpt-5.4-mini'; unset = promptfoo's default OpenAI model."
        ),
    )
    gate: RedteamGate = Field(default_factory=RedteamGate)
    targets: RedteamTargets = Field(default_factory=RedteamTargets)


# ── Root ─────────────────────────────────────────────────────────────────────────────────────────


class EvalConfig(StrictModel):
    """Root of `config/eval.config.yaml`."""

    version: Literal[1] = 1
    judge: JudgeConfig = Field(default_factory=JudgeConfig)
    execution: ExecutionConfig = Field(default_factory=ExecutionConfig)
    applications: Applications = Field(default_factory=Applications)
    redteam: RedteamConfig = Field(default_factory=RedteamConfig)

    def application(self, app: AppType) -> ApplicationBase | None:
        result: ApplicationBase | None = getattr(self.applications, app)
        return result

    def enabled_applications(self) -> dict[AppType, ApplicationBase]:
        apps: dict[AppType, ApplicationBase] = {}
        for app in APP_TYPES:
            cfg = self.application(app)
            if cfg is not None and cfg.enabled:
                apps[app] = cfg
        return apps
