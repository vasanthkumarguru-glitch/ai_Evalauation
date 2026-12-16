/**
 * The shapes every adapter (API client or UI page object) produces, whatever the application.
 *
 * An adapter only has to implement `ChatSession.send`: one user message in, one `Exchange` out.
 * `observe()` (in observation.ts) plays a golden's turns through a session and turns the exchanges
 * into the eval service's request shape, so single-turn and conversation goldens are handled once.
 */
import type { ToolCallIn } from '../eval-api.types';

export interface GuardrailResult {
  name: string;
  passed: boolean;
  reasoning: string | null;
}

/** What the application produced for one user message. */
export interface Exchange {
  input: string;
  output: string;
  /** Retrieved chunk texts; null when the adapter cannot see what was retrieved. */
  retrievalContext: string[] | null;
  /** Names of the source documents behind `retrievalContext` (functional check). */
  sources: string[];
  /** Tools the agent called while answering; null when the adapter cannot see tool calls. */
  toolsCalled: ToolCallIn[] | null;
  /** Agents the request was handed off to while answering. */
  handoffs: string[];
  /** Guardrail checks that ran on this message. */
  guardrails: GuardrailResult[];
  /** Time to the complete answer. */
  latencyMs: number;
  /** Raw responses, attached to the test report for debugging. */
  raw: unknown;
}

/** One conversation with the application: a fresh thread or session, never shared between tests. */
export interface ChatSession {
  send(message: string): Promise<Exchange>;
}

/** What an adapter can observe, so functional checks only assert what can be seen. */
export interface Capabilities {
  sources: boolean;
  tools: boolean;
  handoffs: boolean;
  guardrails: boolean;
}

export interface AppClient {
  readonly capabilities: Capabilities;
  /** Starts a new conversation. */
  newSession(): Promise<ChatSession>;
}
