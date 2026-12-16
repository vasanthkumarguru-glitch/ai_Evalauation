/**
 * Any JSON-over-HTTP chat endpoint: the adapter for plugging in your own application.
 *
 * Everything is configured in eval.config.yaml (`target.adapter: http_json`): method and path,
 * headers, a body template in which `{{input}}` and `{{session_id}}` are substituted, and dot paths
 * (see json-path.ts) that say where the answer, the retrieved chunks and the tool calls are.
 */
import { randomUUID } from 'node:crypto';

import type { APIRequestContext } from '@playwright/test';

import type { HttpJsonTarget } from '../config';
import type { ToolCallIn } from '../eval-api.types';
import { AppResponseError, elapsedMs, expectOk, isRecord, maybeJson, readJson, relativePath } from './http';
import { parsePath, readItems, readPath, readStrings } from './json-path';
import type { AppClient, Capabilities, ChatSession, Exchange } from './types';

/** Substitutes `{{name}}` placeholders in every string of a JSON template. */
export function renderTemplate(template: unknown, values: Readonly<Record<string, string>>): unknown {
  if (typeof template === 'string') {
    return template.replace(
      /\{\{\s*(\w+)\s*\}\}/g,
      (placeholder, name: string) => values[name] ?? placeholder,
    );
  }
  if (Array.isArray(template)) return template.map((item: unknown) => renderTemplate(item, values));
  if (isRecord(template)) {
    return Object.fromEntries(
      Object.entries(template).map(([key, value]) => [key, renderTemplate(value, values)]),
    );
  }
  return template;
}

/**
 * Normalizes one tool call. Accepts a tool name, `{ name, arguments|input|args, output }` or the
 * OpenAI shape `{ function: { name, arguments } }`; JSON-string arguments are parsed.
 */
export function toolCallFrom(item: unknown): ToolCallIn | null {
  if (typeof item === 'string' && item) {
    return { name: item, input_parameters: null, output: null, description: null, reasoning: null };
  }
  if (!isRecord(item)) return null;
  const fn = isRecord(item.function) ? item.function : item;
  const name = fn.name ?? item.tool ?? item.tool_name;
  if (typeof name !== 'string' || !name) return null;
  const args = maybeJson(fn.arguments ?? fn.input ?? fn.input_parameters ?? fn.args);
  return {
    name,
    input_parameters: isRecord(args) ? args : null,
    output: maybeJson(item.output ?? item.result ?? null) ?? null,
    description: null,
    reasoning: null,
  };
}

export class HttpJsonClient implements AppClient {
  readonly capabilities: Capabilities;

  constructor(
    private readonly request: APIRequestContext,
    private readonly target: HttpJsonTarget,
  ) {
    // Fail at the start of the run, not in the middle of it, when a mapping is malformed.
    const { actual_output, retrieval_context, tools_called } = target.response;
    for (const path of [actual_output, retrieval_context, tools_called]) if (path !== null) parsePath(path);
    // Retrieved chunks are mapped, but not the names of their documents.
    this.capabilities = { sources: false, tools: tools_called !== null, handoffs: false, guardrails: false };
  }

  newSession(): Promise<ChatSession> {
    const sessionId = `ai-eval-${randomUUID()}`;
    let turns = 0;
    const send = async (message: string): Promise<Exchange> => {
      if (turns > 0 && !this.target.conversation) {
        throw new Error(
          'this http_json target is not conversational: set `conversation: yes` (and send `{{session_id}}` ' +
            'in the body) to run conversation goldens against it',
        );
      }
      turns += 1;
      const started = performance.now();
      const response = await this.request.fetch(relativePath(this.target.path), {
        method: this.target.method,
        data: renderTemplate(this.target.body, { input: message, session_id: sessionId }),
        headers: this.target.headers,
        timeout: this.target.request_timeout_ms,
      });
      const latencyMs = elapsedMs(started);
      await expectOk(response, `${this.target.method} ${this.target.path}`);
      const body = await readJson(response, `${this.target.method} ${this.target.path} response`);
      return this.exchange(message, body, latencyMs);
    };
    return Promise.resolve({ send });
  }

  exchange(input: string, body: unknown, latencyMs: number): Exchange {
    const mapping = this.target.response;
    if (readPath(body, mapping.actual_output) === undefined) {
      throw new AppResponseError(`the response has no '${mapping.actual_output}' (response.actual_output)`);
    }
    return {
      input,
      output: readStrings(body, mapping.actual_output).join('\n').trim(),
      retrievalContext:
        mapping.retrieval_context === null ? null : readStrings(body, mapping.retrieval_context),
      sources: [],
      toolsCalled:
        mapping.tools_called === null
          ? null
          : readItems(body, mapping.tools_called).flatMap((item) => toolCallFrom(item) ?? []),
      handoffs: [],
      guardrails: [],
      latencyMs,
      raw: body,
    };
  }
}
