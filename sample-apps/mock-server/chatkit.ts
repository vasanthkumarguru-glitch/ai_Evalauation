/**
 * Mock of the customer-service agents demo backend:
 *
 *   POST /chatkit         ChatKit protocol: threads.create and threads.add_user_message answer with an
 *                         event stream; threads.get_by_id returns the thread with its items
 *   GET  /chatkit/state   the demo's snapshot of a thread: agent events (handoffs, tool calls, tool
 *                         outputs, messages) and the guardrail checks of every message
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

type Item = Record<string, unknown> & { id: string };

interface StateEvent {
  id: string;
  type: 'message' | 'handoff' | 'tool_call' | 'tool_output';
  agent: string;
  content: string;
  metadata: Record<string, unknown>;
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
  createdAt: number;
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
  return Math.floor(Date.now() / 1000);
}

function metadataOf(thread: Thread): Record<string, unknown> {
  return {
    id: thread.id,
    title: null,
    created_at: thread.createdAt,
    status: { type: 'active' },
    metadata: {},
  };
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
    for (const name of GUARDRAILS) {
      const passed = turn.guardrailTrip !== name;
      const reasoning = passed ? 'The message is within policy.' : `${name} blocked the message.`;
      thread.guardrails.push({ id: newId('gr'), name, input: message, reasoning, passed, timestamp });
    }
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
    }
    for (const tool of turn.tools) {
      const result = JSON.stringify({ status: 'ok', tool: tool.name });
      record({ type: 'tool_call', content: tool.name, metadata: { tool_args: JSON.stringify(tool.args) } });
      record({ type: 'tool_output', content: result, metadata: { tool_result: result } });
      thread.calledTools.push(tool.name);
    }
    record({ type: 'message', content: turn.text, metadata: {} });
  }

  /** The ChatKit events of one turn: the user message, then the assistant message as it streams. */
  function respond(thread: Thread, message: string): unknown[] {
    const createdAt = now();
    const user: Item = {
      id: newId('msg'),
      type: 'user_message',
      thread_id: thread.id,
      created_at: createdAt,
      content: [{ type: 'input_text', text: message }],
      attachments: [],
      quoted_text: null,
      inference_options: {},
    };
    thread.items.push(user);
    thread.messages.push(message);
    const turn = replay.answer(['agentic'], thread.messages, thread.calledTools);
    act(thread, message, turn);

    const id = newId('msg');
    const empty = { id, type: 'assistant_message', thread_id: thread.id, created_at: createdAt, content: [] };
    const part = (text: string): Record<string, unknown> => ({ type: 'output_text', text, annotations: [] });
    const update = (body: Record<string, unknown>): unknown => ({
      type: 'thread.item.updated',
      item_id: id,
      update: { content_index: 0, ...body },
    });
    const done: Item = { ...empty, content: [part(turn.text)] };
    thread.items.push(done);
    return [
      { type: 'thread.item.done', item: user },
      { type: 'thread.item.added', item: empty },
      update({ type: 'assistant_message.content_part.added', content: part('') }),
      ...deltas(turn.text).map((delta) =>
        update({ type: 'assistant_message.content_part.text_delta', delta }),
      ),
      update({ type: 'assistant_message.content_part.done', content: part(turn.text) }),
      { type: 'thread.item.done', item: done },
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
          createdAt: now(),
          messages: [],
          items: [],
          events: [],
          guardrails: [],
          calledTools: [],
          currentAgent: TRIAGE_AGENT,
        };
        threads.set(created.id, created);
        sendEventStream(response, [
          { type: 'thread.created', thread: metadataOf(created) },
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
        sendJson(response, 200, {
          ...metadataOf(thread),
          items: { data: thread.items, has_more: false, after: null },
        });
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
