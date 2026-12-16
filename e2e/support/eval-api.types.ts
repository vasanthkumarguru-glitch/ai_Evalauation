/* eslint-disable */
/**
 * Generated from config/schema/eval-api.schema.json by scripts/generate-types.ts.
 * Do not edit: change the Pydantic models, then run `npm run config:schema && npm run config:types`.
 */

export type JsonValue = unknown;

/**
 * Schema root that bundles every contract type (only used to generate TypeScript types).
 */
export interface EvalApiContract {
  request: EvaluateRequest;
  response: EvaluateResponse;
  capture: CaptureRecord;
  health: HealthResponse;
}
export interface EvaluateRequest {
  application: 'agentic' | 'rag' | 'chatbot';
  golden_id: string;
  case: SingleTurnCase | ConversationCase;
  run_id: string | null;
  metadata: {
    [k: string]: JsonValue;
  };
}
/**
 * One question and the application's answer.
 */
export interface SingleTurnCase {
  kind: 'single_turn';
  input: string;
  actual_output: string;
  /**
   * Retrieved chunks; null when the adapter does not capture sources.
   */
  retrieval_context: string[] | null;
  /**
   * Tools the agent called; [] = none, null = not captured.
   */
  tools_called: ToolCallIn[] | null;
  latency_ms: number | null;
}
export interface ToolCallIn {
  name: string;
  input_parameters: {
    [k: string]: JsonValue;
  } | null;
  output: JsonValue;
  description: string | null;
  reasoning: string | null;
}
/**
 * A whole conversation: the golden's user turns and the application's replies.
 */
export interface ConversationCase {
  kind: 'conversation';
  /**
   * @minItems 1
   */
  turns: [TurnIn, ...TurnIn[]];
}
export interface TurnIn {
  role: 'user' | 'assistant';
  content: string;
  retrieval_context: string[] | null;
  tools_called: ToolCallIn[] | null;
  latency_ms: number | null;
}
export interface EvaluateResponse {
  application: 'agentic' | 'rag' | 'chatbot';
  golden_id: string;
  run_id: string | null;
  /**
   * No metric failed or errored (skipped metrics do not count).
   */
  passed: boolean;
  results: MetricResult[];
}
export interface MetricResult {
  metric: string;
  deepeval_class: string;
  kind: 'single_turn' | 'multi_turn';
  custom: boolean;
  status: 'passed' | 'failed' | 'skipped' | 'error';
  /**
   * Mean over `repeat` measurements.
   */
  score: number | null;
  /**
   * One score per measurement.
   */
  scores: number[];
  threshold: number;
  /**
   * DeepEval's verdict (all measurements must pass).
   */
  success: boolean | null;
  reason: string | null;
  error: string | null;
  evaluation_cost: number | null;
  duration_ms: number;
  judge: string | null;
  cached: boolean;
}
/**
 * One line of a capture file (reports/captures/<run-id>/*.jsonl).
 */
export interface CaptureRecord {
  schema_version: 1;
  /**
   * ISO 8601 timestamp.
   */
  captured_at: string;
  interface: 'api' | 'ui';
  /**
   * Playwright project, e.g. rag-api.
   */
  project: string | null;
  request: EvaluateRequest;
  /**
   * Inline verdict, if scored.
   */
  response: EvaluateResponse | null;
}
export interface HealthResponse {
  status: 'ok';
  version: string;
  config_path: string;
  applications: ('agentic' | 'rag' | 'chatbot')[];
  judge: string | null;
  mode: 'inline' | 'capture_only';
}
