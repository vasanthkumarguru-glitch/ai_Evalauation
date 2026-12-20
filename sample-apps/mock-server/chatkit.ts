/**
 * Mock of the customer-service agents demo backend:
 *
 *   POST /chatkit         ChatKit protocol: threads.create and threads.add_user_message answer with an
 *                         event stream; threads.get_by_id returns the thread with its items
 *   GET  /chatkit/state   the demo's snapshot of a thread: agent events (handoffs, tool calls, tool
 *                         outputs, messages) and the guardrail checks of the latest message
 *
 * Event shapes follow the real backend (openai-cs-agents-demo@bd7bfca with openai-chatkit 1.4.0),
 * including its quirks: tool arguments arrive parsed, each handoff to the booking or seat agent is
 * followed by an argument-less `tool_call` event for its `on_handoff` callback, and when a guardrail
 * trips, the partly streamed answer is removed and the refusal arrives as a single `thread.item.done`.
 */
import { randomBytes } from 'node:crypto';

import {
  type RequestContext,
  type Route,
  deltas,
  isRecord,
  jsonBody,
  sendEventStream,
  sendJson,
} from './http';
import type { Replay, ReplayTurn } from './replay';

export const TRIAGE_AGENT = 'Triage Agent';
export const AGENTS = [
  TRIAGE_AGENT,
  'FAQ Agent',
  'Flight Information Agent',
  'Seat and Special Services Agent',
  'Booking and Cancellation Agent',
  'Refunds and Compensation Agent',
];
export const GUARDRAILS = ['Relevance Guardrail', 'Jailbreak Guardrail'];
/** The callbacks the demo runs when it hands off to these agents (see `isHandoffHook` in the client). */
export const HANDOFF_HOOKS: Readonly<Record<string, string>> = {
  'Booking and Cancellation Agent': 'on_booking_handoff',
  'Seat and Special Services Agent': 'on_seat_booking_handoff',
};

type Item = Record<string, unknown> & { id: string };

interface StateEvent {
  id: string;
  type: 'message' | 'handoff' | 'tool_call' | 'tool_output';
  agent: string;
  content: string;
  metadata: Record<string, unknown> | null;
  timestamp: number;
}

interface GuardrailCheck {
  id: string;
  name: string;
  input: string;
  reasoning: string;
  passed: boolean;
  timestamp: number;
}

interface Thread {
  id: string;
  createdAt: string;
  messages: string[];
  items: Item[];
  events: StateEvent[];
  guardrails: GuardrailCheck[];
  calledTools: string[];
  currentAgent: string;
}

function newId(prefix: string): string {
  return `${prefix}_${randomBytes(6).toString('hex')}`;
}

function now(): number {
  return Date.now();
}

function isoNow(): string {
  return new Date().toISOString();
}

function metadataOf(thread: Thread): Record<string, unknown> {
  return { id: thread.id, created_at: thread.createdAt, status: { type: 'active' }, metadata: {} };
}

function clientEffect(name: string, thread: Thread): unknown {
  return { type: 'client_effect', name, data: { thread_id: thread.id, ts: Date.now() / 1000 } };
}

function outputText(text: string): Record<string, unknown> {
  return { annotations: [], text, type: 'output_text' };
}

function inputText(params: Record<string, unknown>): string | null {
  const input = params.input;
  if (!isRecord(input) || !Array.isArray(input.content)) return null;
  const parts: unknown[] = input.content;
  return parts
    .map((part) => (isRecord(part) && typeof part.text === 'string' ? part.text : ''))
    .join('')
    .trim();
}

export function chatKitRoutes(replay: Replay): Route[] {
  const threads = new Map<string, Thread>();

  /** Records what the agents did for one turn (the state endpoint's view). */
  function act(thread: Thread, message: string, turn: ReplayTurn): void {
    const timestamp = now();
    // Like the demo, the snapshot holds the guardrail checks of the latest message only.
    thread.guardrails = GUARDRAILS.map((name) => {
      const passed = turn.guardrailTrip !== name;
      const reasoning = passed ? 'The message is within policy.' : `${name} blocked the message.`;
      return { id: newId('gr'), name, input: message, reasoning, passed, timestamp };
    });
    if (turn.guardrailTrip !== null) return; // a tripped guardrail stops the agents before they act
    const record = (event: Omit<StateEvent, 'id' | 'agent' | 'timestamp'>): void => {
      thread.events.push({ id: newId('ev'), agent: thread.currentAgent, timestamp, ...event });
    };
    for (const target of turn.handoffs) {
      const source = thread.currentAgent;
      record({
        type: 'handoff',
        content: `${source} -> ${target}`,
        metadata: { source_agent: source, target_agent: target },
      });
      thread.currentAgent = target;
      const hook = HANDOFF_HOOKS[target];
      if (hook) record({ type: 'tool_call', content: hook, metadata: null });
    }
    for (const tool of turn.tools) {
      const result = `[mock] ${tool.name} completed`;
      record({ type: 'tool_call', content: tool.name, metadata: { tool_args: tool.args } });
      record({ type: 'tool_output', content: result, metadata: { tool_result: result } });
      thread.calledTools.push(tool.name);
    }
    record({ type: 'message', content: turn.text, metadata: null });
  }

  /** An answer as the demo streams it: the item, its content part, text deltas, then the whole item. */
  function streamedAnswer(thread: Thread, text: string): { events: unknown[]; item: Item } {
    const id = newId('msg');
    const empty = { id, thread_id: thread.id, created_at: isoNow(), type: 'assistant_message', content: [] };
    const update = (body: Record<string, unknown>): unknown => ({
      type: 'thread.item.updated',
      item_id: id,
      update: { ...body, content_index: 0 },
    });
    const item: Item = { ...empty, content: [outputText(text)] };
    const events = [
      { type: 'thread.item.added', item: empty },
      update({ type: 'assistant_message.content_part.added', content: outputText('') }),
      ...deltas(text).map((delta) => update({ type: 'assistant_message.content_part.text_delta', delta })),
      update({ type: 'assistant_message.content_part.done', content: outputText(text) }),
      { type: 'thread.item.done', item },
    ];
    return { events, item };
  }

  /** A tripped guardrail: the answer the agent had started is removed and the refusal replaces it. */
  function blockedAnswer(thread: Thread, refusal: string): { events: unknown[]; item: Item } {
    const started = streamedAnswer(thread, 'Sure, here is');
    const item: Item = {
      id: newId('msg'),
      thread_id: thread.id,
      created_at: isoNow(),
      type: 'assistant_message',
      content: [outputText(refusal)],
    };
    const events = [
      ...started.events.slice(0, 3), // added, content_part.added, the first delta
      { type: 'thread.item.removed', item_id: started.item.id },
      { type: 'thread.item.done', item },
    ];
    return { events, item };
  }

  /** The ChatKit events of one turn, in the demo's order: the user message, then the answer. */
  function respond(thread: Thread, message: string): unknown[] {
    const user: Item = {
      id: newId('msg'),
      thread_id: thread.id,
      created_at: isoNow(),
      type: 'user_message',
      content: [{ type: 'input_text', text: message }],
      attachments: [],
      inference_options: {},
    };
    thread.items.push(user);
    thread.messages.push(message);
    const turn = replay.answer(['agentic'], thread.messages, thread.calledTools);
    act(thread, message, turn);
    const answer =
      turn.guardrailTrip === null ? streamedAnswer(thread, turn.text) : blockedAnswer(thread, turn.text);
    thread.items.push(answer.item);
    return [
      { type: 'thread.item.done', item: user },
      { type: 'stream_options', stream_options: { allow_cancel: true } },
      clientEffect('runner_bind_thread', thread),
      ...answer.events,
      clientEffect('runner_state_update', thread),
    ];
  }

  function chatkit(context: RequestContext): void {
    const { response } = context;
    const request = jsonBody(context);
    if (!isRecord(request) || typeof request.type !== 'string') {
      sendJson(response, 400, { error: 'expected a ChatKit request: { type, params }' });
      return;
    }
    const params = isRecord(request.params) ? request.params : {};
    const thread = typeof params.thread_id === 'string' ? threads.get(params.thread_id) : undefined;

    switch (request.type) {
      case 'threads.create': {
        const message = inputText(params);
        if (!message) {
          sendJson(response, 400, { error: 'threads.create needs params.input with text content' });
          return;
        }
        const created: Thread = {
          id: newId('thr'),
          createdAt: isoNow(),
          messages: [],
          items: [],
          events: [],
          guardrails: [],
          calledTools: [],
          currentAgent: TRIAGE_AGENT,
        };
        threads.set(created.id, created);
        sendEventStream(response, [
          {
            type: 'thread.created',
            thread: { ...metadataOf(created), items: { data: [], has_more: false } },
          },
          ...respond(created, message),
        ]);
        return;
      }
      case 'threads.add_user_message': {
        const message = inputText(params);
        if (!thread || !message) {
          sendJson(response, thread ? 400 : 404, {
            error: thread ? 'params.input has no text' : 'unknown thread_id',
          });
          return;
        }
        sendEventStream(response, respond(thread, message));
        return;
      }
      case 'threads.get_by_id':
        if (!thread) {
          sendJson(response, 404, { error: 'unknown thread_id' });
          return;
        }
        sendJson(response, 200, { ...metadataOf(thread), items: { data: thread.items, has_more: false } });
        return;
      default:
        sendJson(response, 400, { error: `the mock does not implement ${request.type}` });
    }
  }

  function state({ response, url }: RequestContext): void {
    const thread = threads.get(url.searchParams.get('thread_id') ?? '');
    sendJson(response, 200, {
      thread_id: thread?.id ?? null,
      current_agent: thread?.currentAgent ?? TRIAGE_AGENT,
      context: {},
      agents: AGENTS.map((name) => ({ name })),
      events: thread?.events ?? [],
      guardrails: thread?.guardrails ?? [],
    });
  }

  return [
    { method: 'POST', path: /^\/chatkit\/?$/, handle: chatkit },
    { method: 'GET', path: /^\/chatkit\/state\/?$/, handle: state },
  ];
}
