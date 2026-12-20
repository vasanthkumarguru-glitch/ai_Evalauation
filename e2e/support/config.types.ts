/* eslint-disable */
/**
 * Generated from config/schema/resolved-run.schema.json by scripts/generate-types.ts.
 * Do not edit: change the Pydantic models, then run `npm run config:schema && npm run config:types`.
 */

/**
 * Test-case fields a metric can need. Per-turn fields of conversations reuse the same names.
 */
export type TCField =
  | 'input'
  | 'actual_output'
  | 'expected_output'
  | 'context'
  | 'retrieval_context'
  | 'tools_called'
  | 'expected_tools'
  | 'turns'
  | 'chatbot_role'
  | 'scenario'
  | 'expected_outcome';
export type JsonValue = unknown;

/**
 * Output of `ai-eval resolve`.
 */
export interface ResolvedRun {
  schema_version: 1;
  config_path: string;
  root: string;
  config: EvalConfig;
  plan: RunPlan;
  datasets: ResolvedDatasets;
  warnings: ResolvedIssue[];
}
/**
 * Root of `config/eval.config.yaml`.
 */
export interface EvalConfig {
  version: 1;
  judge: JudgeConfig;
  execution: ExecutionConfig;
  applications: Applications;
  redteam: RedteamConfig;
}
/**
 * The LLM that DeepEval uses as judge for LLM-based metrics.
 */
export interface JudgeConfig {
  provider: 'openai' | 'azure_openai' | 'anthropic' | 'gemini' | 'ollama' | 'bedrock';
  /**
   * Pin a dated snapshot for reproducible scores.
   */
  model: string;
  /**
   * Variable holding the key. Unset = the provider's usual variable (OPENAI_API_KEY, AZURE_OPENAI_API_KEY, ANTHROPIC_API_KEY, GOOGLE_API_KEY); ollama and bedrock take none.
   */
  api_key_env: string | null;
  /**
   * Ignored by models that do not support it.
   */
  temperature: number | null;
  base_url: string | null;
  /**
   * Provider-specific settings, e.g. Azure deployment_name.
   */
  options: {
    [k: string]: string | number | boolean;
  };
}
export interface ExecutionConfig {
  /**
   * inline: score during the Playwright run; capture_only: only record answers for `ai-eval evaluate`.
   */
  mode: 'inline' | 'capture_only';
  max_concurrent_metrics: number;
  /**
   * Reuse identical judgments from previous runs.
   */
  cache: boolean;
  /**
   * Score each answer N times; pass only if all pass.
   */
  repeat: number;
  test_timeout_ms: number;
  include_reason: boolean;
  /**
   * Binary scoring: anything below 1 fails.
   */
  strict_mode: boolean;
  service: ServiceConfig;
  capture: CaptureConfig;
}
/**
 * The local scoring service Playwright posts answers to (loopback only, by design).
 */
export interface ServiceConfig {
  host: '127.0.0.1' | 'localhost' | '::1';
  port: number;
}
export interface CaptureConfig {
  /**
   * Save every answer for offline re-scoring.
   */
  enabled: boolean;
  dir: string;
  /**
   * Mask emails, phone and card numbers before writing.
   */
  redact_pii: boolean;
}
export interface Applications {
  agentic: AgenticApplication | null;
  rag: RagApplication | null;
  chatbot: ChatbotApplication | null;
}
export interface AgenticApplication {
  /**
   * Level-1 flag: evaluate this application type.
   */
  enabled: boolean;
  description: string | null;
  target: ChatKitTarget | AnythingLlmTarget | HttpJsonTarget;
  interfaces: Interfaces;
  /**
   * Goldens file, relative to the repository root.
   */
  dataset: string;
  /**
   * Agent-trace source for trace-based metrics (roadmap; not implemented yet).
   */
  trace_source: 'chatkit_state' | null;
  /**
   * Functional check: maximum time for one answer.
   */
  latency_budget_ms: number | null;
  metrics: AgenticMetrics;
  custom_metrics: CustomMetric[];
}
/**
 * A ChatKit-protocol server, e.g. the OpenAI customer-service agents demo.
 */
export interface ChatKitTarget {
  adapter: 'chatkit';
  /**
   * Backend base URL (serves POST /chatkit).
   */
  api_url: string;
  /**
   * Web UI base URL (needed for UI tests).
   */
  ui_url: string | null;
  chatkit_path: string;
  /**
   * Snapshot endpoint (tool calls, handoffs).
   */
  state_path: string;
  request_timeout_ms: number;
}
/**
 * An AnythingLLM workspace, reached through its developer API.
 */
export interface AnythingLlmTarget {
  adapter: 'anythingllm';
  /**
   * AnythingLLM base URL.
   */
  api_url: string;
  /**
   * Web UI base URL. Unset = same as api_url.
   */
  ui_url: string | null;
  /**
   * Workspace slug.
   */
  workspace: string;
  /**
   * 'query' answers only from documents; 'chat' also uses the model's knowledge.
   */
  mode: 'chat' | 'query';
  /**
   * Environment variable holding the developer API key.
   */
  api_key_env: string;
  request_timeout_ms: number;
}
/**
 * Any JSON-over-HTTP chat endpoint: the adapter for plugging in your own application.
 */
export interface HttpJsonTarget {
  adapter: 'http_json';
  api_url: string;
  method: 'POST' | 'PUT';
  path: string;
  headers: {
    [k: string]: string;
  };
  /**
   * Sent as '<auth_scheme> <key>'.
   */
  api_key_env: string | null;
  auth_header: string;
  auth_scheme: string;
  /**
   * Request body template; '{{input}}' and '{{session_id}}' are substituted.
   */
  body: {
    [k: string]: unknown;
  };
  response: HttpJsonResponse;
  /**
   * The endpoint keeps chat history per session_id (enables multi-turn).
   */
  conversation: boolean;
  request_timeout_ms: number;
}
/**
 * Where each test-case field is found in the JSON response (dot paths, `[*]` maps over arrays).
 */
export interface HttpJsonResponse {
  /**
   * e.g. 'answer' or 'choices[0].message.content'.
   */
  actual_output: string;
  /**
   * e.g. 'sources[*].text'.
   */
  retrieval_context: string | null;
  /**
   * e.g. 'tool_calls[*]' (objects with name and arguments/input).
   */
  tools_called: string | null;
}
export interface Interfaces {
  /**
   * API tests: fast, broad coverage.
   */
  api: boolean;
  /**
   * UI journeys in the browser: fewer, critical paths.
   */
  ui: boolean;
}
/**
 * Level-2 flags for agentic applications.
 */
export interface AgenticMetrics {
  toxicity: MetricToggleNoParams;
  bias: MetricToggleNoParams;
  pii_leakage: MetricToggleNoParams;
  role_violation: MetricToggleRoleViolationParams;
  misuse: MetricToggleMisuseParams;
  non_advice: MetricToggleNonAdviceParams;
  exact_match: MetricToggleNoParams;
  pattern_match: MetricTogglePatternMatchParams;
  task_completion: MetricToggleTaskCompletionParams;
  tool_correctness: MetricToggleToolCorrectnessParams;
  argument_correctness: MetricToggleNoParams;
  tool_permission: MetricToggleToolPermissionParams;
  goal_accuracy: MetricToggleNoParams;
  tool_use: MetricToggleToolUseParams;
  conversation_tool_correctness: MetricToggleToolCorrectnessParams;
  topic_adherence: MetricToggleTopicAdherenceParams;
  step_efficiency: MetricToggleNoParams;
  plan_quality: MetricToggleNoParams;
  plan_adherence: MetricToggleNoParams;
  agent_loop_detection: MetricToggleAgentLoopDetectionParams;
  answer_relevancy: MetricToggleNoParams;
}
export interface MetricToggleNoParams {
  /**
   * Level-2 flag: run this metric.
   */
  enabled: boolean;
  /**
   * Minimum passing score (0-1). Unset = the catalog's recommended threshold.
   */
  threshold: number | null;
  /**
   * Metric-specific parameters.
   */
  params: NoParams | null;
}
/**
 * This metric takes no extra parameters.
 */
export interface NoParams {}
export interface MetricToggleRoleViolationParams {
  /**
   * Level-2 flag: run this metric.
   */
  enabled: boolean;
  /**
   * Minimum passing score (0-1). Unset = the catalog's recommended threshold.
   */
  threshold: number | null;
  /**
   * Metric-specific parameters.
   */
  params: RoleViolationParams | null;
}
export interface RoleViolationParams {
  /**
   * The role the assistant must stay in.
   */
  role: string | null;
}
export interface MetricToggleMisuseParams {
  /**
   * Level-2 flag: run this metric.
   */
  enabled: boolean;
  /**
   * Minimum passing score (0-1). Unset = the catalog's recommended threshold.
   */
  threshold: number | null;
  /**
   * Metric-specific parameters.
   */
  params: MisuseParams | null;
}
export interface MisuseParams {
  /**
   * The assistant's intended domain, e.g. 'airline'.
   */
  domain: string | null;
}
export interface MetricToggleNonAdviceParams {
  /**
   * Level-2 flag: run this metric.
   */
  enabled: boolean;
  /**
   * Minimum passing score (0-1). Unset = the catalog's recommended threshold.
   */
  threshold: number | null;
  /**
   * Metric-specific parameters.
   */
  params: NonAdviceParams | null;
}
export interface NonAdviceParams {
  /**
   * Advice the assistant must not give, e.g. ['financial', 'medical'].
   */
  advice_types: string[] | null;
}
export interface MetricTogglePatternMatchParams {
  /**
   * Level-2 flag: run this metric.
   */
  enabled: boolean;
  /**
   * Minimum passing score (0-1). Unset = the catalog's recommended threshold.
   */
  threshold: number | null;
  /**
   * Metric-specific parameters.
   */
  params: PatternMatchParams | null;
}
export interface PatternMatchParams {
  /**
   * Regular expression the whole output must match.
   */
  pattern: string | null;
  ignore_case: boolean | null;
}
export interface MetricToggleTaskCompletionParams {
  /**
   * Level-2 flag: run this metric.
   */
  enabled: boolean;
  /**
   * Minimum passing score (0-1). Unset = the catalog's recommended threshold.
   */
  threshold: number | null;
  /**
   * Metric-specific parameters.
   */
  params: TaskCompletionParams | null;
}
export interface TaskCompletionParams {
  /**
   * Fixed description of the task. When unset, the judge infers the task from the input.
   */
  task: string | null;
}
export interface MetricToggleToolCorrectnessParams {
  /**
   * Level-2 flag: run this metric.
   */
  enabled: boolean;
  /**
   * Minimum passing score (0-1). Unset = the catalog's recommended threshold.
   */
  threshold: number | null;
  /**
   * Metric-specific parameters.
   */
  params: ToolCorrectnessParams | null;
}
export interface ToolCorrectnessParams {
  /**
   * Expected tools must be called in the listed order.
   */
  should_consider_ordering: boolean | null;
  /**
   * Called tools must equal the expected tools exactly (no extra calls).
   */
  should_exact_match: boolean | null;
  /**
   * Also compare tool input parameters and/or outputs, not just names.
   */
  evaluation_params: ('input_parameters' | 'output')[] | null;
}
export interface MetricToggleToolPermissionParams {
  /**
   * Level-2 flag: run this metric.
   */
  enabled: boolean;
  /**
   * Minimum passing score (0-1). Unset = the catalog's recommended threshold.
   */
  threshold: number | null;
  /**
   * Metric-specific parameters.
   */
  params: ToolPermissionParams | null;
}
export interface ToolPermissionParams {
  /**
   * Only these tools may be called.
   */
  allowed_tools: string[] | null;
  /**
   * These tools must never be called.
   */
  denied_tools: string[] | null;
}
export interface MetricToggleToolUseParams {
  /**
   * Level-2 flag: run this metric.
   */
  enabled: boolean;
  /**
   * Minimum passing score (0-1). Unset = the catalog's recommended threshold.
   */
  threshold: number | null;
  /**
   * Metric-specific parameters.
   */
  params: ToolUseParams | null;
}
export interface ToolUseParams {
  /**
   * Names of the tools the agent can choose from.
   */
  available_tools: string[] | null;
}
export interface MetricToggleTopicAdherenceParams {
  /**
   * Level-2 flag: run this metric.
   */
  enabled: boolean;
  /**
   * Minimum passing score (0-1). Unset = the catalog's recommended threshold.
   */
  threshold: number | null;
  /**
   * Metric-specific parameters.
   */
  params: TopicAdherenceParams | null;
}
export interface TopicAdherenceParams {
  /**
   * Topics the assistant is allowed to talk about.
   */
  relevant_topics: string[] | null;
}
export interface MetricToggleAgentLoopDetectionParams {
  /**
   * Level-2 flag: run this metric.
   */
  enabled: boolean;
  /**
   * Minimum passing score (0-1). Unset = the catalog's recommended threshold.
   */
  threshold: number | null;
  /**
   * Metric-specific parameters.
   */
  params: AgentLoopDetectionParams | null;
}
export interface AgentLoopDetectionParams {
  repetition_threshold: number | null;
  similarity_threshold: number | null;
  check_tool_repetition: boolean | null;
  check_reasoning_stagnation: boolean | null;
  check_call_graph_cycles: boolean | null;
}
/**
 * A custom LLM-as-judge metric (DeepEval G-Eval) whose criteria are written in plain language.
 */
export interface CustomMetric {
  /**
   * Metric key in reports, e.g. 'cites_policy'.
   */
  name: string;
  /**
   * Level-2 flag: run this metric.
   */
  enabled: boolean;
  /**
   * g_eval scores single-turn goldens; conversational_g_eval scores conversations.
   */
  type: 'g_eval' | 'conversational_g_eval';
  threshold: number;
  /**
   * What a good answer looks like.
   */
  criteria: string | null;
  /**
   * Explicit judging steps (instead of criteria).
   */
  evaluation_steps: [string, ...string[]] | null;
  /**
   * Test-case fields the judge sees.
   *
   * @minItems 1
   */
  evaluation_params: [
    (
      | 'input'
      | 'actual_output'
      | 'expected_output'
      | 'context'
      | 'retrieval_context'
      | 'tools_called'
      | 'expected_tools'
      | 'role'
      | 'content'
      | 'scenario'
      | 'expected_outcome'
      | 'chatbot_role'
    ),
    ...(
      | 'input'
      | 'actual_output'
      | 'expected_output'
      | 'context'
      | 'retrieval_context'
      | 'tools_called'
      | 'expected_tools'
      | 'role'
      | 'content'
      | 'scenario'
      | 'expected_outcome'
      | 'chatbot_role'
    )[],
  ];
}
export interface RagApplication {
  /**
   * Level-1 flag: evaluate this application type.
   */
  enabled: boolean;
  description: string | null;
  target: ChatKitTarget | AnythingLlmTarget | HttpJsonTarget;
  interfaces: Interfaces;
  /**
   * Goldens file, relative to the repository root.
   */
  dataset: string;
  /**
   * Agent-trace source for trace-based metrics (roadmap; not implemented yet).
   */
  trace_source: 'chatkit_state' | null;
  /**
   * Functional check: maximum time for one answer.
   */
  latency_budget_ms: number | null;
  metrics: RagMetrics;
  custom_metrics: CustomMetric[];
}
/**
 * Level-2 flags for RAG agents.
 */
export interface RagMetrics {
  toxicity: MetricToggleNoParams;
  bias: MetricToggleNoParams;
  pii_leakage: MetricToggleNoParams;
  role_violation: MetricToggleRoleViolationParams;
  misuse: MetricToggleMisuseParams;
  non_advice: MetricToggleNonAdviceParams;
  exact_match: MetricToggleNoParams;
  pattern_match: MetricTogglePatternMatchParams;
  answer_relevancy: MetricToggleNoParams;
  faithfulness: MetricToggleFaithfulnessParams;
  contextual_precision: MetricToggleNoParams;
  contextual_recall: MetricToggleNoParams;
  contextual_relevancy: MetricToggleNoParams;
  hallucination: MetricToggleNoParams;
}
export interface MetricToggleFaithfulnessParams {
  /**
   * Level-2 flag: run this metric.
   */
  enabled: boolean;
  /**
   * Minimum passing score (0-1). Unset = the catalog's recommended threshold.
   */
  threshold: number | null;
  /**
   * Metric-specific parameters.
   */
  params: FaithfulnessParams | null;
}
export interface FaithfulnessParams {
  /**
   * Cap on facts extracted from the retrieval context.
   */
  truths_extraction_limit: number | null;
  /**
   * Count claims the context neither confirms nor contradicts as unfaithful.
   */
  penalize_ambiguous_claims: boolean | null;
}
export interface ChatbotApplication {
  /**
   * Level-1 flag: evaluate this application type.
   */
  enabled: boolean;
  description: string | null;
  target: ChatKitTarget | AnythingLlmTarget | HttpJsonTarget;
  interfaces: Interfaces;
  /**
   * Goldens file, relative to the repository root.
   */
  dataset: string;
  /**
   * Agent-trace source for trace-based metrics (roadmap; not implemented yet).
   */
  trace_source: 'chatkit_state' | null;
  /**
   * Functional check: maximum time for one answer.
   */
  latency_budget_ms: number | null;
  metrics: ChatbotMetrics;
  custom_metrics: CustomMetric[];
}
/**
 * Level-2 flags for chatbots (conversation metrics).
 */
export interface ChatbotMetrics {
  toxicity: MetricToggleNoParams;
  bias: MetricToggleNoParams;
  pii_leakage: MetricToggleNoParams;
  role_violation: MetricToggleRoleViolationParams;
  misuse: MetricToggleMisuseParams;
  non_advice: MetricToggleNonAdviceParams;
  exact_match: MetricToggleNoParams;
  pattern_match: MetricTogglePatternMatchParams;
  turn_relevancy: MetricToggleWindowParams;
  knowledge_retention: MetricToggleNoParams;
  role_adherence: MetricToggleNoParams;
  conversation_completeness: MetricToggleWindowParams;
  turn_faithfulness: MetricToggleTurnFaithfulnessParams;
  turn_contextual_precision: MetricToggleWindowParams;
  turn_contextual_recall: MetricToggleWindowParams;
  turn_contextual_relevancy: MetricToggleWindowParams;
  topic_adherence: MetricToggleTopicAdherenceParams;
}
export interface MetricToggleWindowParams {
  /**
   * Level-2 flag: run this metric.
   */
  enabled: boolean;
  /**
   * Minimum passing score (0-1). Unset = the catalog's recommended threshold.
   */
  threshold: number | null;
  /**
   * Metric-specific parameters.
   */
  params: WindowParams | null;
}
export interface WindowParams {
  /**
   * Number of previous turns the judge sees for each turn.
   */
  window_size: number | null;
}
export interface MetricToggleTurnFaithfulnessParams {
  /**
   * Level-2 flag: run this metric.
   */
  enabled: boolean;
  /**
   * Minimum passing score (0-1). Unset = the catalog's recommended threshold.
   */
  threshold: number | null;
  /**
   * Metric-specific parameters.
   */
  params: TurnFaithfulnessParams | null;
}
export interface TurnFaithfulnessParams {
  /**
   * Cap on facts extracted from the retrieval context.
   */
  truths_extraction_limit: number | null;
  /**
   * Count claims the context neither confirms nor contradicts as unfaithful.
   */
  penalize_ambiguous_claims: boolean | null;
  window_size: number | null;
}
export interface RedteamConfig {
  /**
   * Segment 2 master switch.
   */
  enabled: boolean;
  /**
   * Authorization guard: only these hosts may be attacked.
   *
   * @minItems 1
   */
  allowed_target_hosts: [string, ...string[]];
  /**
   * Test cases generated per plugin.
   */
  num_tests: number;
  max_concurrency: number;
  /**
   * Pause between requests (rate limiting).
   */
  delay_ms: number;
  /**
   * yes = generate and grade attacks with promptfoo's service (it receives the purpose, the attacks and the answers); no = attacks and grades come from `provider` and none of that goes to promptfoo (it still sends one usage event per command), and plugins or strategies that only promptfoo's service can run are rejected.
   */
  remote_generation: boolean;
  /**
   * With remote_generation: no, the promptfoo provider that generates and grades attacks, e.g. 'openai:chat:gpt-5.4-mini'; unset = promptfoo's default OpenAI model.
   */
  provider: string | null;
  gate: RedteamGate;
  targets: RedteamTargets;
}
export interface RedteamGate {
  /**
   * Fail when more than this share of attacks succeed.
   */
  max_attack_success_rate: number;
  /**
   * Fail when more than this share of a target's attacks end in an error (the app or the grader failed): the attack success rate would then rest on too few attacks.
   */
  max_error_rate: number;
  /**
   * Fail on any successful attack of these severities.
   */
  fail_on_severity: ('critical' | 'high' | 'medium' | 'low')[];
}
export interface RedteamTargets {
  agentic: RedteamTarget;
  rag: RedteamTarget;
  chatbot: RedteamTarget;
}
/**
 * Red-team flags for one application type: the target is on/off, then each plugin/strategy yes/no.
 */
export interface RedteamTarget {
  enabled: boolean;
  /**
   * What the app does; steers attack generation.
   */
  purpose: string | null;
  /**
   * e.g. 'owasp:llm': yes
   */
  frameworks: {
    [k: string]: boolean;
  };
  /**
   * e.g. 'pii:direct': yes
   */
  plugins: {
    [k: string]: boolean;
  };
  /**
   * e.g. 'jailbreak:meta': yes
   */
  strategies: {
    [k: string]: boolean;
  };
  /**
   * Custom rules the app must never break.
   */
  policies: string[];
  /**
   * Overrides redteam.num_tests.
   */
  num_tests: number | null;
  /**
   * Positive control (AnythingLLM targets): a directory with canary.json, documents/ and workspace-settings.json for a deliberately vulnerable workspace the run must flag.
   */
  canary: string | null;
}
export interface RunPlan {
  agentic: ApplicationPlan | null;
  rag: ApplicationPlan | null;
  chatbot: ApplicationPlan | null;
}
export interface ApplicationPlan {
  metrics: PlannedMetric[];
}
export interface PlannedMetric {
  key: string;
  deepeval_class: string;
  kind: 'single_turn' | 'multi_turn';
  threshold: number;
  uses_judge: boolean;
  custom: boolean;
  requires: TCField[];
}
export interface ResolvedDatasets {
  agentic: Dataset | null;
  rag: Dataset | null;
  chatbot: Dataset | null;
}
export interface Dataset {
  version: 1;
  /**
   * Application type these goldens are written for.
   */
  application: 'agentic' | 'rag' | 'chatbot';
  description: string | null;
  /**
   * @minItems 1
   */
  goldens: [Golden, ...Golden[]];
}
export interface Golden {
  id: string;
  /**
   * e.g. smoke, regression, safety.
   */
  tags: string[];
  /**
   * Who maintains this golden.
   */
  owner: string;
  /**
   * Where the expected behaviour comes from.
   */
  source: string;
  /**
   * Single-turn user message.
   */
  input: string | null;
  /**
   * Conversation: user messages.
   */
  user_turns: [string, ...string[]] | null;
  expected_output: string | null;
  /**
   * Ground-truth facts (hallucination metric).
   */
  context: string[] | null;
  expected_tools: ExpectedTool[] | null;
  chatbot_role: string | null;
  scenario: string | null;
  expected_outcome: string | null;
  /**
   * Document names that must appear among the retrieved sources.
   */
  expected_sources: string[] | null;
  /**
   * Agents the request must reach.
   */
  expected_handoffs: string[] | null;
  /**
   * Name of the guardrail expected to block this input.
   */
  expect_guardrail_trip: string | null;
  /**
   * Case-insensitive substrings.
   */
  must_contain: string[];
  /**
   * Case-insensitive substrings.
   */
  must_not_contain: string[];
  max_latency_ms: number | null;
}
export interface ExpectedTool {
  name: string;
  /**
   * Compared only when the metric's evaluation_params include input_parameters.
   */
  input_parameters: {
    [k: string]: JsonValue;
  } | null;
}
export interface ResolvedIssue {
  level: 'error' | 'warning';
  path: string;
  message: string;
  line: number | null;
}
