/**
 * A ChatKit-protocol backend, such as the OpenAI customer-service agents demo.
 *
 *   POST {chatkit_path}  { type: 'threads.create', params: { input } }                      → event stream
 *   POST {chatkit_path}  { type: 'threads.add_user_message', params: { thread_id, input } } → event stream
 *   GET  {state_path}?thread_id=…  → { current_agent, events: [{ id, type, agent, content, metadata }],
 *                                      guardrails: [{ id, name, passed, reasoning }] }
 *
 * The stream carries the assistant's reply (`thread.item.*` events, see the openai-chatkit package).
 * Server-side tool calls are not part of the ChatKit stream, so tool calls, handoffs and guardrail
 * results come from the demo's state endpoint, keeping only what is new since the previous turn.
 */
import type { APIRequestContext } from '@playwright/test';
import { z } from 'zod';

import type { ChatKitTarget } from '../config';
import type { ToolCallIn } from '../eval-api.types';
import {
  AppResponseError,
  elapsedMs,
  expectOk,
  isRecord,
  maybeJson,
  parseWith,
  readJson,
  relativePath,
} from './http';
import { parseSseJson } from './sse';
import type { AppClient, Capabilities, ChatSession, Exchange, GuardrailResult } from './types';

// ── Requests ─────────────────────────────────────────────────────────────────────────────────────

function userInput(text: string): Record<string, unknown> {
  return {
    content: [{ type: 'input_text', text }],
    attachments: [],
    quoted_text: null,
    inference_options: {},
  };
}

export function chatKitRequest(message: string, threadId: string | null): Record<string, unknown> {
  return threadId === null
    ? { type: 'threads.create', params: { input: userInput(message) }, metadata: {} }
    : {
        type: 'threads.add_user_message',
        params: { thread_id: threadId, input: userInput(message) },
        metadata: {},
      };
}

/** True for the request types that start an assistant turn (used to spot them in UI network traffic). */
export function isTurnRequest(body: unknown): body is { type: string; params?: { thread_id?: string } } {
  return isRecord(body) && (body.type === 'threads.create' || body.type === 'threads.add_user_message');
}

// ── The event stream ─────────────────────────────────────────────────────────────────────────────

const ContentPart = z.looseObject({ text: z.string().nullish() });
const AssistantItem = z.looseObject({
  type: z.literal('assistant_message'),
  id: z.string(),
  content: z.array(ContentPart).nullish(),
});
const ItemUpdate = z.looseObject({
  type: z.string(),
  content_index: z.number().int().nonnegative().nullish(),
  delta: z.string().nullish(),
  content: ContentPart.nullish(),
});

export interface ChatKitReply {
  threadId: string | null;
  text: string;
  errors: string[];
  events: Record<string, unknown>[];
}

function applyUpdate(
  messages: Map<string, string[]>,
  itemId: string,
  update: z.infer<typeof ItemUpdate>,
): void {
  if (!update.type.startsWith('assistant_message.')) return;
  const parts = messages.get(itemId) ?? [];
  const index = update.content_index ?? 0;
  if (update.type === 'assistant_message.content_part.text_delta') {
    parts[index] = (parts[index] ?? '') + (update.delta ?? '');
  } else if (typeof update.content?.text === 'string') {
    parts[index] = update.content.text; // content_part.added / content_part.done
  }
  messages.set(itemId, parts);
}

/** Collects the assistant's reply (all assistant messages of the turn) from a ChatKit event stream. */
export function parseChatKitStream(body: string): ChatKitReply {
  let threadId: string | null = null;
  const messages = new Map<string, string[]>(); // assistant message id → content parts, in stream order
  const errors: string[] = [];
  const events = parseSseJson(body).filter(isRecord);

  for (const event of events) {
    switch (event.type) {
      case 'thread.created': {
        const thread = event.thread;
        if (isRecord(thread) && typeof thread.id === 'string') threadId = thread.id;
        break;
      }
      case 'thread.item.added':
      case 'thread.item.done':
      case 'thread.item.replaced': {
        const item = AssistantItem.safeParse(event.item);
        if (item.success)
          messages.set(
            item.data.id,
            (item.data.content ?? []).map((part) => part.text ?? ''),
          );
        break;
      }
      case 'thread.item.updated': {
        const update = ItemUpdate.safeParse(event.update);
        if (typeof event.item_id === 'string' && update.success)
          applyUpdate(messages, event.item_id, update.data);
        break;
      }
      case 'thread.item.removed':
        if (typeof event.item_id === 'string') messages.delete(event.item_id);
        break;
      case 'error': {
        const detail = [event.message, event.code].find((value) => typeof value === 'string' && value !== '');
        errors.push(typeof detail === 'string' ? detail : 'unknown error');
        break;
      }
      default:
        break;
    }
  }
  const text = [...messages.values()]
    .map((parts) => parts.join('').trim())
    .filter(Boolean)
    .join('\n\n');
  return { threadId, text, errors, events };
}

// ── The state endpoint ───────────────────────────────────────────────────────────────────────────

const StateEvent = z.looseObject({
  id: z.string().nullish(),
  type: z.string(),
  agent: z.string().nullish(),
  content: z.unknown().optional(),
  metadata: z.record(z.string(), z.unknown()).nullish(),
});
type StateEvent = z.infer<typeof StateEvent>;

const Guardrail = z.looseObject({
  id: z.string().nullish(),
  name: z.string(),
  passed: z.boolean(),
  reasoning: z.string().nullish(),
});
type Guardrail = z.infer<typeof Guardrail>;

const State = z.looseObject({
  current_agent: z.string().nullish(),
  events: z.array(StateEvent).nullish(),
  guardrails: z.array(Guardrail).nullish(),
});

/** What the previous turns of a thread already reported, so each turn keeps only its own events. */
export class StateCursor {
  readonly eventIds = new Set<string>();
  eventCount = 0;
  readonly guardrailIds = new Set<string>();
}

export interface TurnState {
  toolsCalled: ToolCallIn[];
  handoffs: string[];
  guardrails: GuardrailResult[];
  currentAgent: string | null;
  raw: unknown;
}

function hasId<T extends { id?: string | null }>(item: T): item is T & { id: string } {
  return typeof item.id === 'string' && item.id !== '';
}

function newEvents(events: StateEvent[], cursor: StateCursor): StateEvent[] {
  // Events with ids are diffed by id (works whether the endpoint returns the whole thread or one
  // turn); without ids, the list is assumed to grow and the new tail is taken.
  const fresh = events.every(hasId)
    ? events.filter((event) => !cursor.eventIds.has(event.id))
    : events.slice(cursor.eventCount);
  for (const event of events) if (hasId(event)) cursor.eventIds.add(event.id);
  cursor.eventCount = events.length;
  return fresh;
}

function newGuardrails(guardrails: Guardrail[], cursor: StateCursor): Guardrail[] {
  // Without ids, the endpoint reports the checks of the latest message only.
  if (!guardrails.every(hasId)) return guardrails;
  const fresh = guardrails.filter((check) => !cursor.guardrailIds.has(check.id));
  for (const check of guardrails) cursor.guardrailIds.add(check.id);
  return fresh;
}

function toolName(event: StateEvent): string {
  const meta = event.metadata ?? {};
  const name = meta.tool_name ?? meta.name ?? event.content;
  return typeof name === 'string' && name ? name : 'unknown_tool';
}

function toolArgs(event: StateEvent): Record<string, unknown> | null {
  const meta = event.metadata ?? {};
  const args = maybeJson(meta.tool_args ?? meta.arguments ?? meta.input);
  return isRecord(args) ? args : null;
}

/**
 * A handoff's own callback, not a tool the model chose. Right after a handoff, the demo logs the
 * handoff's `on_handoff` function (e.g. `on_booking_handoff`) as a `tool_call` event without
 * arguments metadata; real tool calls always carry `metadata.tool_args`. It never gets a tool output.
 */
function isHandoffHook(event: StateEvent, previous: StateEvent | undefined): boolean {
  return event.type === 'tool_call' && (event.metadata ?? null) === null && previous?.type === 'handoff';
}

/** Tool calls in call order, each paired with the next tool output that follows it. */
export function toolCallsFrom(events: readonly StateEvent[]): ToolCallIn[] {
  const calls: ToolCallIn[] = [];
  const awaitingOutput: ToolCallIn[] = [];
  for (const [index, event] of events.entries()) {
    if (isHandoffHook(event, events[index - 1])) continue;
    if (event.type === 'tool_call') {
      const call: ToolCallIn = {
        name: toolName(event),
        input_parameters: toolArgs(event),
        output: null,
        description: null,
        reasoning: null,
      };
      calls.push(call);
      awaitingOutput.push(call);
    } else if (event.type === 'tool_output') {
      const call = awaitingOutput.shift();
      if (call) call.output = maybeJson(event.metadata?.tool_result ?? event.content ?? null) ?? null;
    }
  }
  return calls;
}

/** Agents the request was handed to, in order. */
export function handoffsFrom(events: readonly StateEvent[]): string[] {
  return events.flatMap((event) => {
    if (event.type !== 'handoff') return [];
    const target = event.metadata?.target_agent;
    if (typeof target === 'string' && target) return [target];
    const arrow = typeof event.content === 'string' ? event.content.split('->')[1]?.trim() : undefined;
    return arrow ? [arrow] : [];
  });
}

/** Reads one state snapshot and returns what happened since the previous call with the same cursor. */
export function parseChatKitState(json: unknown, cursor: StateCursor): TurnState {
  const state = parseWith(State, json, 'ChatKit state');
  const events = newEvents(state.events ?? [], cursor);
  const guardrails = newGuardrails(state.guardrails ?? [], cursor).map((check) => ({
    name: check.name,
    passed: check.passed,
    reasoning: check.reasoning ?? null,
  }));
  return {
    toolsCalled: toolCallsFrom(events),
    handoffs: handoffsFrom(events),
    guardrails,
    currentAgent: state.current_agent ?? null,
    raw: json,
  };
}

export function chatKitExchange(
  input: string,
  reply: ChatKitReply,
  state: TurnState,
  latencyMs: number,
): Exchange {
  return {
    input,
    output: reply.text,
    retrievalContext: null,
    sources: [],
    toolsCalled: state.toolsCalled,
    handoffs: state.handoffs,
    guardrails: state.guardrails,
    latencyMs,
    raw: { stream: reply.events, state: state.raw },
  };
}

// ── Reading a thread back ────────────────────────────────────────────────────────────────────────

const ThreadItem = z.looseObject({ type: z.string(), content: z.array(ContentPart).nullish() });
const ThreadSnapshot = z.looseObject({ items: z.looseObject({ data: z.array(ThreadItem) }) });

/** The assistant text after the thread's last user message (`threads.get_by_id`, items ascending). */
export function lastReplyFromThread(json: unknown): string {
  const items = parseWith(ThreadSnapshot, json, 'ChatKit thread').items.data;
  const lastUser = items.findLastIndex((item) => item.type === 'user_message');
  return items
    .slice(lastUser + 1)
    .filter((item) => item.type === 'assistant_message')
    .map((item) =>
      (item.content ?? [])
        .map((part) => part.text ?? '')
        .join('')
        .trim(),
    )
    .filter(Boolean)
    .join('\n\n');
}

// ── Client ───────────────────────────────────────────────────────────────────────────────────────

export class ChatKitClient implements AppClient {
  readonly capabilities: Capabilities = { sources: false, tools: true, handoffs: true, guardrails: true };

  constructor(
    private readonly request: APIRequestContext,
    private readonly target: ChatKitTarget,
  ) {}

  newSession(): Promise<ChatSession> {
    let threadId: string | null = null;
    const cursor = new StateCursor();
    const send = async (message: string): Promise<Exchange> => {
      const started = performance.now();
      const response = await this.request.post(relativePath(this.target.chatkit_path), {
        data: chatKitRequest(message, threadId),
        headers: { accept: 'text/event-stream' },
        timeout: this.target.request_timeout_ms,
      });
      const latencyMs = elapsedMs(started);
      await expectOk(response, 'ChatKit request');
      const reply = parseChatKitStream(await response.text());
      if (reply.errors.length > 0)
        throw new AppResponseError(`ChatKit stream error: ${reply.errors.join('; ')}`);
      threadId ??= reply.threadId;
      if (threadId === null) throw new AppResponseError('the ChatKit stream has no thread.created event');
      const state = await this.turnState(threadId, cursor);
      return chatKitExchange(message, reply, state, latencyMs);
    };
    return Promise.resolve({ send });
  }

  /** The thread's latest assistant reply, read through the protocol (fallback for UI tests). */
  async lastReply(threadId: string): Promise<string> {
    const response = await this.request.post(relativePath(this.target.chatkit_path), {
      data: { type: 'threads.get_by_id', params: { thread_id: threadId }, metadata: {} },
      timeout: this.target.request_timeout_ms,
    });
    await expectOk(response, 'ChatKit threads.get_by_id');
    return lastReplyFromThread(await readJson(response, 'ChatKit threads.get_by_id'));
  }

  /** Tool calls, handoffs and guardrail results of the thread's latest turn. */
  async turnState(threadId: string, cursor: StateCursor): Promise<TurnState> {
    const response = await this.request.get(relativePath(this.target.state_path), {
      params: { thread_id: threadId },
      timeout: this.target.request_timeout_ms,
    });
    await expectOk(response, 'ChatKit state');
    return parseChatKitState(await readJson(response, 'ChatKit state'), cursor);
  }
}
