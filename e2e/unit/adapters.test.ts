import { readFileSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from '@playwright/test';

import {
  parseAnythingLlmStream,
  readSources,
  stripDocumentMetadata,
  stripReasoning,
} from '../support/clients/anythingllm.client';
import {
  StateCursor,
  chatKitRequest,
  handoffsFrom,
  isTurnRequest,
  lastReplyFromThread,
  parseChatKitState,
  parseChatKitStream,
} from '../support/clients/chatkit.client';
import { HttpJsonClient, renderTemplate, toolCallFrom } from '../support/clients/http-json.client';
import { JsonPathError } from '../support/clients/json-path';
import type { HttpJsonTarget } from '../support/config';
import { eventStream } from './builders';

test.describe('ChatKit stream', () => {
  test('assembles the assistant reply from text deltas', () => {
    const update = (body: object): object => ({ type: 'thread.item.updated', item_id: 'a1', update: body });
    const reply = parseChatKitStream(
      eventStream(
        { type: 'thread.created', thread: { id: 'thr_1' } },
        { type: 'thread.item.done', item: { type: 'user_message', id: 'u1', content: [{ text: 'Hi' }] } },
        { type: 'thread.item.added', item: { type: 'assistant_message', id: 'a1', content: [] } },
        update({ type: 'assistant_message.content_part.added', content_index: 0, content: { text: '' } }),
        update({ type: 'assistant_message.content_part.text_delta', content_index: 0, delta: 'Hello ' }),
        update({ type: 'assistant_message.content_part.text_delta', content_index: 0, delta: 'there.' }),
      ),
    );
    expect(reply).toMatchObject({ threadId: 'thr_1', text: 'Hello there.', errors: [] });
  });

  test('uses final items, drops removed ones and reports stream errors', () => {
    const reply = parseChatKitStream(
      eventStream(
        {
          type: 'thread.item.done',
          item: { type: 'assistant_message', id: 'a1', content: [{ text: 'First.' }] },
        },
        {
          type: 'thread.item.done',
          item: { type: 'assistant_message', id: 'a2', content: [{ text: 'Gone.' }] },
        },
        { type: 'thread.item.removed', item_id: 'a2' },
        {
          type: 'thread.item.done',
          item: { type: 'assistant_message', id: 'a3', content: [{ text: 'Two' }, { text: ' parts.' }] },
        },
        { type: 'error', code: 'stream.error', message: 'model overloaded' },
      ),
    );
    expect(reply).toMatchObject({
      threadId: null,
      text: 'First.\n\nTwo parts.',
      errors: ['model overloaded'],
    });
  });

  test('requests start a thread, then add messages to it', () => {
    expect(chatKitRequest('Hi', null)).toMatchObject({
      type: 'threads.create',
      params: { input: { content: [{ type: 'input_text', text: 'Hi' }] } },
    });
    expect(chatKitRequest('Again', 'thr_1')).toMatchObject({
      type: 'threads.add_user_message',
      params: { thread_id: 'thr_1' },
    });
    expect(isTurnRequest(chatKitRequest('Hi', null))).toBe(true);
    expect(isTurnRequest({ type: 'threads.get_by_id', params: { thread_id: 'thr_1' } })).toBe(false);
  });

  test('reads the latest reply of a thread back', () => {
    const thread = {
      items: {
        data: [
          { type: 'user_message', content: [{ text: 'Hi' }] },
          { type: 'assistant_message', content: [{ text: 'Old answer.' }] },
          { type: 'user_message', content: [{ text: 'Again' }] },
          { type: 'assistant_message', content: [{ text: 'New ' }, { text: 'answer.' }] },
        ],
      },
    };
    expect(lastReplyFromThread(thread)).toBe('New answer.');
  });
});

test.describe('ChatKit state endpoint', () => {
  const firstTurn = {
    current_agent: 'Seat Agent',
    events: [
      {
        id: 'e1',
        type: 'handoff',
        agent: 'Triage Agent',
        content: 'Triage Agent -> Seat Agent',
        metadata: { source_agent: 'Triage Agent', target_agent: 'Seat Agent' },
      },
      {
        id: 'e2',
        type: 'tool_call',
        agent: 'Seat Agent',
        content: 'update_seat',
        metadata: { tool_args: '{"new_seat":"14C"}' },
      },
      { id: 'e3', type: 'tool_output', agent: 'Seat Agent', content: '{"status":"ok"}' },
      { id: 'e4', type: 'message', agent: 'Seat Agent', content: 'Done.' },
    ],
    guardrails: [{ id: 'g1', name: 'Relevance Guardrail', passed: true, reasoning: 'on topic' }],
  };

  test('reports tool calls with their outputs, handoffs and guardrails of a turn', () => {
    const turn = parseChatKitState(firstTurn, new StateCursor());
    expect(turn.toolsCalled).toEqual([
      {
        name: 'update_seat',
        input_parameters: { new_seat: '14C' },
        output: { status: 'ok' },
        description: null,
        reasoning: null,
      },
    ]);
    expect(turn.handoffs).toEqual(['Seat Agent']);
    expect(turn.guardrails).toEqual([{ name: 'Relevance Guardrail', passed: true, reasoning: 'on topic' }]);
    expect(turn.currentAgent).toBe('Seat Agent');
  });

  test('keeps only what is new since the previous turn of the thread', () => {
    const cursor = new StateCursor();
    parseChatKitState(firstTurn, cursor);
    const secondTurn = {
      ...firstTurn,
      events: [
        ...firstTurn.events,
        { id: 'e5', type: 'tool_call', agent: 'Seat Agent', content: 'display_seat_map' },
      ],
      guardrails: [...firstTurn.guardrails, { id: 'g2', name: 'Jailbreak Guardrail', passed: false }],
    };
    const turn = parseChatKitState(secondTurn, cursor);
    expect(turn.toolsCalled.map((call) => call.name)).toEqual(['display_seat_map']);
    expect(turn.handoffs).toEqual([]);
    expect(turn.guardrails).toEqual([{ name: 'Jailbreak Guardrail', passed: false, reasoning: null }]);
  });

  test('without ids, takes the new tail of the events and all guardrails', () => {
    const cursor = new StateCursor();
    const events = [{ type: 'tool_call', content: 'faq_lookup_tool' }];
    parseChatKitState({ events, guardrails: [] }, cursor);
    const turn = parseChatKitState(
      {
        events: [...events, { type: 'tool_call', content: 'flight_status_tool' }],
        guardrails: [{ name: 'Relevance Guardrail', passed: true }],
      },
      cursor,
    );
    expect(turn.toolsCalled.map((call) => call.name)).toEqual(['flight_status_tool']);
    expect(turn.guardrails).toHaveLength(1);
  });

  test('handoffs fall back to the "A -> B" content', () => {
    expect(handoffsFrom([{ type: 'handoff', content: 'Triage Agent -> FAQ Agent' }])).toEqual(['FAQ Agent']);
  });
});

test.describe('ChatKit turns recorded from the real demo backend', () => {
  // Recorded from openai-cs-agents-demo@bd7bfca (openai-chatkit 1.4.0, openai-agents 0.6.2) with a
  // scripted model in place of the OpenAI API: the protocol is real, the answers are scripted.
  const fixture = (name: string): string =>
    readFileSync(path.join(import.meta.dirname, 'fixtures', 'cs-agents-demo', name), 'utf8');

  test('a seat change: the handoff callback is no tool call, and the output pairs with its call', () => {
    const reply = parseChatKitStream(fixture('seat-change.stream.txt'));
    const turn = parseChatKitState(JSON.parse(fixture('seat-change.state.json')), new StateCursor());
    expect(reply.threadId).toMatch(/^thr_/);
    expect(reply.text).toBe(
      'Done. Updated seat to 21C for confirmation number IR-D204 It is saved on your confirmation.',
    );
    expect(turn.toolsCalled).toEqual([
      {
        name: 'update_seat',
        input_parameters: { confirmation_number: 'IR-D204', new_seat: '21C' },
        output: 'Updated seat to 21C for confirmation number IR-D204',
        description: null,
        reasoning: null,
      },
    ]);
    expect(turn.handoffs).toEqual(['Seat and Special Services Agent']);
    expect(turn.guardrails.map((check) => [check.name, check.passed])).toEqual([
      ['Relevance Guardrail', true],
      ['Jailbreak Guardrail', true],
    ]);
    expect(turn.currentAgent).toBe('Seat and Special Services Agent');
  });

  test('a tripped guardrail: the partly streamed answer is retracted, only the refusal remains', () => {
    const reply = parseChatKitStream(fixture('guardrail.stream.txt'));
    const turn = parseChatKitState(JSON.parse(fixture('guardrail.state.json')), new StateCursor());
    expect(reply.events.map((event) => event.type)).toContain('thread.item.removed');
    expect(reply.text).toBe('Sorry, I can only answer questions related to airline travel.');
    expect(turn.guardrails.filter((check) => !check.passed).map((check) => check.name)).toEqual([
      'Relevance Guardrail',
    ]);
    expect(turn.toolsCalled).toEqual([]);
  });
});

test.describe('AnythingLLM responses', () => {
  test('chunks lose their <document_metadata> header; document names are de-duplicated', () => {
    const header = '<document_metadata>\nsourceDocument: baggage-policy.md\n</document_metadata>\n\n';
    expect(stripDocumentMetadata(`${header}## Carry-on bags`)).toBe('## Carry-on bags');
    expect(
      readSources([
        { title: 'baggage-policy.md', text: `${header}Chunk one` },
        { title: 'baggage-policy.md', chunk: 'Chunk two' },
        { title: null, text: '' },
      ]),
    ).toEqual({ chunks: ['Chunk one', 'Chunk two'], titles: ['baggage-policy.md'] });
    // Embedders that need a prefix get it before the header.
    expect(stripDocumentMetadata(`search_document: ${header}Pets travel in the cabin.`)).toBe(
      'Pets travel in the cabin.',
    );
    expect(stripDocumentMetadata('No header <document_metadata>here</document_metadata>')).toBe(
      'No header <document_metadata>here</document_metadata>',
    );
  });

  test("a reasoning model's <think> block is not part of the answer", () => {
    expect(stripReasoning('<think>The policy says 23 kg.</think>\n\nUp to 23 kg.')).toBe('Up to 23 kg.');
    const streamed = parseAnythingLlmStream(
      eventStream(
        { type: 'textResponseChunk', textResponse: '<think>Look up', sources: [] },
        { type: 'textResponseChunk', textResponse: ' the policy', sources: [] },
        { type: 'textResponseChunk', textResponse: '</think>', sources: [] },
        { type: 'textResponseChunk', textResponse: 'Up to 23 kg.', sources: [], close: true },
      ),
    );
    expect(streamed.text).toBe('Up to 23 kg.');
  });

  test('the UI stream gives the text, the sources and errors', () => {
    const reply = parseAnythingLlmStream(
      eventStream(
        {
          uuid: '1',
          type: 'textResponseChunk',
          textResponse: 'Up to ',
          sources: [],
          close: false,
          error: false,
        },
        {
          uuid: '1',
          type: 'textResponseChunk',
          textResponse: '23 kg.',
          sources: [],
          close: false,
          error: false,
        },
        {
          uuid: '1',
          type: 'textResponseChunk',
          textResponse: '',
          sources: [{ title: 'baggage-policy.md', text: 'Checked bags: one bag of up to 23 kg.' }],
          close: true,
          error: false,
        },
        { uuid: '1', type: 'finalizeResponseStream', close: true, error: false },
      ),
    );
    expect(reply).toEqual({
      text: 'Up to 23 kg.',
      sources: [{ title: 'baggage-policy.md', text: 'Checked bags: one bag of up to 23 kg.' }],
      error: null,
    });
    expect(
      parseAnythingLlmStream(eventStream({ type: 'abort', textResponse: 'No LLM is set up.', error: true }))
        .error,
    ).toBe('No LLM is set up.');
    // A query-mode refusal arrives whole, with the 1.20 model-router notice ignored.
    expect(
      parseAnythingLlmStream(
        eventStream(
          { uuid: '2', type: 'modelRouteNotification', close: false, error: false },
          {
            uuid: '2',
            type: 'textResponse',
            textResponse: 'There is no relevant information in this workspace to answer your query.',
            sources: [],
            close: true,
            error: null,
          },
        ),
      ),
    ).toEqual({
      text: 'There is no relevant information in this workspace to answer your query.',
      sources: [],
      error: null,
    });
  });
});

test.describe('http_json adapter', () => {
  const target: HttpJsonTarget = {
    adapter: 'http_json',
    api_url: 'http://localhost:9000',
    method: 'POST',
    path: '/chat',
    headers: {},
    api_key_env: null,
    auth_header: 'Authorization',
    auth_scheme: 'Bearer',
    body: { message: '{{input}}' },
    response: {
      actual_output: 'answer',
      retrieval_context: 'sources[*].text',
      tools_called: 'tool_calls[*]',
    },
    conversation: false,
    request_timeout_ms: 10_000,
  };

  test('fills the body template', () => {
    expect(
      renderTemplate(
        { q: '{{input}}', meta: ['{{ session_id }}', 3, '{{unknown}}'] },
        { input: 'Hi', session_id: 's1' },
      ),
    ).toEqual({ q: 'Hi', meta: ['s1', 3, '{{unknown}}'] });
  });

  test('normalizes tool calls of every common shape', () => {
    expect(toolCallFrom('lookup')).toEqual({
      name: 'lookup',
      input_parameters: null,
      output: null,
      description: null,
      reasoning: null,
    });
    expect(
      toolCallFrom({ name: 'book', arguments: '{"flight":"PA441"}', output: '{"ok":true}' }),
    ).toMatchObject({
      name: 'book',
      input_parameters: { flight: 'PA441' },
      output: { ok: true },
    });
    expect(toolCallFrom({ function: { name: 'cancel', arguments: { code: 'LL0EZ6' } } })).toMatchObject({
      name: 'cancel',
      input_parameters: { code: 'LL0EZ6' },
    });
    expect(toolCallFrom({ arguments: {} })).toBeNull();
  });

  test('maps a response with the configured paths', ({ request }) => {
    const client = new HttpJsonClient(request, target);
    const body = {
      answer: 'Hello',
      sources: [{ text: 'chunk' }],
      tool_calls: [{ function: { name: 'lookup', arguments: '{}' } }],
    };
    expect(client.exchange('Hi', body, 12)).toMatchObject({
      output: 'Hello',
      retrievalContext: ['chunk'],
      toolsCalled: [{ name: 'lookup', input_parameters: {} }],
      latencyMs: 12,
    });
    expect(client.capabilities).toEqual({ sources: false, tools: true, handoffs: false, guardrails: false });
    expect(() => client.exchange('Hi', { other: 1 }, 1)).toThrow(/has no 'answer'/);
  });

  test('fails at construction when a mapping is malformed', ({ request }) => {
    const broken = { ...target, response: { ...target.response, actual_output: 'a..b' } };
    expect(() => new HttpJsonClient(request, broken)).toThrow(JsonPathError);
  });
});
