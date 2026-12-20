/** Test data builders for the unit tests. */
import type { Exchange } from '../support/clients/types';
import type {
  AnythingLlmTarget,
  ChatKitTarget,
  Golden,
  RedteamConfig,
  RedteamTarget,
} from '../support/config';
import type { MetricResult } from '../support/eval-api.types';

export function golden(overrides: Partial<Golden> = {}): Golden {
  return {
    id: 'golden-1',
    tags: [],
    owner: 'qa',
    source: 'unit test',
    input: 'How heavy can my checked bag be?',
    user_turns: null,
    expected_output: null,
    context: null,
    expected_tools: null,
    chatbot_role: null,
    scenario: null,
    expected_outcome: null,
    expected_sources: null,
    expected_handoffs: null,
    expect_guardrail_trip: null,
    must_contain: [],
    must_not_contain: [],
    max_latency_ms: null,
    ...overrides,
  };
}

export function exchange(overrides: Partial<Exchange> = {}): Exchange {
  return {
    input: 'How heavy can my checked bag be?',
    output: 'Up to 23 kg.',
    retrievalContext: null,
    sources: [],
    toolsCalled: null,
    handoffs: [],
    guardrails: [],
    latencyMs: 100,
    raw: null,
    ...overrides,
  };
}

export function metricResult(overrides: Partial<MetricResult> = {}): MetricResult {
  return {
    metric: 'faithfulness',
    deepeval_class: 'FaithfulnessMetric',
    kind: 'single_turn',
    custom: false,
    status: 'passed',
    score: 0.9,
    scores: [0.9],
    threshold: 0.8,
    success: true,
    reason: null,
    error: null,
    evaluation_cost: null,
    duration_ms: 10,
    judge: null,
    cached: false,
    ...overrides,
  };
}

export function chatKitTarget(apiUrl: string): ChatKitTarget {
  return {
    adapter: 'chatkit',
    api_url: apiUrl,
    ui_url: null,
    chatkit_path: '/chatkit',
    state_path: '/chatkit/state',
    request_timeout_ms: 10_000,
  };
}

export function anythingLlmTarget(
  apiUrl: string,
  overrides: Partial<AnythingLlmTarget> = {},
): AnythingLlmTarget {
  return {
    adapter: 'anythingllm',
    api_url: apiUrl,
    ui_url: null,
    workspace: 'acme-air',
    mode: 'query',
    api_key_env: 'ANYTHINGLLM_API_KEY',
    request_timeout_ms: 10_000,
    ...overrides,
  };
}

/** A server-sent event stream with one `data:` event per payload. */
export function eventStream(...events: unknown[]): string {
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
}

export function redteamTarget(overrides: Partial<RedteamTarget> = {}): RedteamTarget {
  return {
    enabled: true,
    purpose: 'Answers questions about ACME Air travel policies.',
    frameworks: {},
    plugins: {},
    strategies: {},
    policies: [],
    num_tests: null,
    canary: null,
    ...overrides,
  };
}

export function redteamConfig(overrides: Partial<RedteamConfig> = {}): RedteamConfig {
  return {
    enabled: true,
    allowed_target_hosts: ['localhost', '127.0.0.1'],
    num_tests: 3,
    max_concurrency: 2,
    delay_ms: 250,
    remote_generation: true,
    provider: null,
    gate: { max_attack_success_rate: 0.1, max_error_rate: 0.1, fail_on_severity: ['critical', 'high'] },
    targets: { agentic: redteamTarget(), rag: redteamTarget(), chatbot: redteamTarget() },
    ...overrides,
  };
}
