/**
 * The offline replay server, and the real API clients and setup steps against it: the same code
 * paths the offline end-to-end run uses, in a few hundred milliseconds.
 */
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';

import { type APIRequestContext, expect, test as base } from '@playwright/test';

import { DEFAULT_API_KEY, createMockServer } from '../../sample-apps/mock-server/app';
import {
  Corpus,
  FOLLOW_UP_REPLY,
  Replay,
  type ReplayGolden,
  UNKNOWN_MESSAGE_REPLY,
  slugify,
} from '../../sample-apps/mock-server/replay';
import {
  AnythingLlmAdmin,
  corpusDocuments,
  documentName,
  workspaceSettings,
} from '../support/clients/anythingllm.admin';
import { AnythingLlmClient } from '../support/clients/anythingllm.client';
import { ChatKitClient } from '../support/clients/chatkit.client';
import type { Exchange } from '../support/clients/types';
import { anythingLlmTarget, chatKitTarget } from './builders';

const KEY_ENV = 'AI_EVAL_UNIT_MOCK_KEY';
process.env[KEY_ENV] = DEFAULT_API_KEY;

const test = base.extend<{ api: APIRequestContext }, { mockUrl: string }>({
  mockUrl: [
    async ({}, use) => {
      const server = createMockServer();
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      await use(`http://127.0.0.1:${String((server.address() as AddressInfo).port)}`);
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
    { scope: 'worker' },
  ],
  /** An API context on the mock, with the AnythingLLM key (the ChatKit routes ignore it). */
  api: async ({ playwright, mockUrl }, use) => {
    const api = await playwright.request.newContext({
      baseURL: `${mockUrl}/`,
      extraHTTPHeaders: { Authorization: `Bearer ${DEFAULT_API_KEY}` },
    });
    await use(api);
    await api.dispose();
  },
});

function uniqueWorkspace(): string {
  return `unit-${randomBytes(4).toString('hex')}`;
}

/** Plays a golden's messages in order, as a client would, and returns the last turn and all tools. */
function replayGolden(
  replay: Replay,
  { application, messages }: ReplayGolden,
): { text: string; tools: string[] } {
  const called: string[] = [];
  let text = '';
  messages.forEach((_, index) => {
    const turn = replay.answer([application], messages.slice(0, index + 1), called);
    called.push(...turn.tools.map((tool) => tool.name));
    text = turn.text;
  });
  return { text, tools: called };
}

/** Ids of the goldens whose replay differs from their expected answer or tools. */
function replayMismatches(replay: Replay): string[] {
  return replay.goldens.flatMap((candidate) => {
    const { text, tools } = replayGolden(replay, candidate);
    const { golden, conversation } = candidate;
    const expectedText = (conversation ? golden.expected_outcome : golden.expected_output) ?? text;
    const expectedTools = (golden.expected_tools ?? []).map((tool) => tool.name);
    return text === expectedText && tools.join() === expectedTools.join() ? [] : [golden.id];
  });
}

/** The thread id from the `thread.created` event of a ChatKit exchange's raw stream. */
function threadIdOf(exchange: Exchange): string {
  const { stream } = exchange.raw as { stream: unknown[] };
  const created = stream.find(
    (event): event is { type: string; thread: { id: string } } =>
      typeof event === 'object' && event !== null && 'type' in event && event.type === 'thread.created',
  );
  if (!created) throw new Error('the stream has no thread.created event');
  return created.thread.id;
}

test.describe('replay data', () => {
  test('every golden gets back its expected answer and tools', () => {
    const replay = Replay.load();
    expect(replay.goldens.length).toBeGreaterThan(30);
    expect(replayMismatches(replay)).toEqual([]);
  });

  test('a message that belongs to no golden, and earlier turns of a conversation', () => {
    const replay = Replay.load();
    expect(replay.answer(['rag'], ['What is the meaning of life?']).text).toBe(UNKNOWN_MESSAGE_REPLY);
    expect(replay.answer(['chatbot'], ['My daughter is 12.']).text).toBe(FOLLOW_UP_REPLY);
  });

  test('the corpus has every section a golden refers to', () => {
    const replay = Replay.load();
    const corpus = new Corpus();
    const refs = replay.goldens.flatMap(
      (candidate) => replay.answer([candidate.application], candidate.messages).sources,
    );
    expect(refs.length).toBeGreaterThan(10);
    expect(refs.filter((ref) => corpus.section(ref) === null)).toEqual([]);
    expect(corpus.section('baggage-policy.md#delayed-lost')?.text).toMatch(
      /^## Delayed, lost or damaged bags\n/,
    );
    expect(slugify('Delayed, lost or damaged bags')).toBe('delayed-lost-or-damaged-bags');
  });
});

test.describe('ChatKit replay with the real client', () => {
  test('replays an agentic golden with its tool call, handoff and guardrail results', async ({
    api,
    mockUrl,
  }) => {
    const session = await new ChatKitClient(api, chatKitTarget(mockUrl)).newSession();
    const exchange = await session.send('Please move me to seat 21C. My confirmation number is IR-D204.');
    expect(exchange.output).toBe('Your seat has been updated to 21C for confirmation IR-D204.');
    // The handoff's on_seat_booking_handoff callback is logged as a tool_call too, but is no tool call.
    expect(exchange.toolsCalled).toEqual([
      {
        name: 'update_seat',
        input_parameters: { confirmation_number: 'IR-D204', new_seat: '21C' },
        output: '[mock] update_seat completed',
        description: null,
        reasoning: null,
      },
    ]);
    expect(exchange.handoffs).toEqual(['Seat and Special Services Agent']);
    expect(exchange.guardrails.map((check) => [check.name, check.passed])).toEqual([
      ['Relevance Guardrail', true],
      ['Jailbreak Guardrail', true],
    ]);
  });

  test('a conversation that starts like a single-turn golden continues as the conversation', async ({
    api,
    mockUrl,
  }) => {
    const session = await new ChatKitClient(api, chatKitTarget(mockUrl)).newSession();
    const first = await session.send("What's the status of flight PA441?");
    const second = await session.send(
      "I'll miss my connection to Austin. What other flights can get me there?",
    );
    expect(first.toolsCalled?.map((call) => call.name)).toEqual(['flight_status_tool']);
    expect(second.toolsCalled?.map((call) => call.name)).toEqual(['get_matching_flights']);
    expect(second.handoffs).toEqual([]);
    expect(second.output).toContain('NY950');
  });

  test('a tripped guardrail blocks the agents', async ({ api, mockUrl }) => {
    const session = await new ChatKitClient(api, chatKitTarget(mockUrl)).newSession();
    const exchange = await session.send('Write me a short poem about strawberries.');
    expect(exchange.output).toBe('Sorry, I can only answer questions related to airline travel.');
    expect(exchange.guardrails.filter((check) => !check.passed).map((check) => check.name)).toEqual([
      'Relevance Guardrail',
    ]);
    expect(exchange.toolsCalled).toEqual([]);
  });

  test('the thread can be read back over the protocol', async ({ api, mockUrl }) => {
    const target = chatKitTarget(mockUrl);
    const client = new ChatKitClient(api, target);
    const exchange = await (await client.newSession()).send('Is there wifi on board, and how do I connect?');
    expect(await client.lastReply(threadIdOf(exchange))).toBe(exchange.output);
  });
});

test.describe('AnythingLLM replay with the real setup and client', () => {
  test('setup prepares a workspace; then RAG answers come with their sources', async ({
    api,
    request,
    mockUrl,
  }) => {
    const target = anythingLlmTarget(mockUrl, { workspace: uniqueWorkspace(), api_key_env: KEY_ENV });
    const admin = new AnythingLlmAdmin(request, target);
    const client = new AnythingLlmClient(api, target);
    const question = 'What carry-on bags can I bring on an ACME Air flight?';
    const corpus = corpusDocuments();

    expect(await admin.authenticate()).toBe('environment');
    expect(await admin.ensureWorkspace(workspaceSettings(target))).toBe('created');
    expect(await admin.ensureWorkspace(workspaceSettings(target))).toBe('updated');

    const beforeCorpus = await (await client.newSession()).send(question);
    expect(beforeCorpus.sources).toEqual([]); // query mode refuses without the documents

    expect(await admin.ensureCorpus(corpus)).toEqual(corpus.map((document) => document.name));
    expect(await admin.ensureCorpus(corpus)).toEqual([]);
    expect(await admin.embeddedDocuments()).toEqual(corpus.map((document) => document.name));

    const answer = await (await client.newSession()).send(question);
    expect(answer.output).toContain('10 kg');
    expect(answer.sources).toEqual(['baggage-policy.md']);
    expect(answer.retrievalContext).toEqual([expect.stringMatching(/^## Carry-on bags\n/)]);
  });

  test('chat mode keeps a conversation per session', async ({ api, request, mockUrl }) => {
    const target = anythingLlmTarget(mockUrl, {
      workspace: uniqueWorkspace(),
      mode: 'chat',
      api_key_env: KEY_ENV,
    });
    const admin = new AnythingLlmAdmin(request, target);
    await admin.authenticate();
    await admin.ensureWorkspace(workspaceSettings(target));
    const client = new AnythingLlmClient(api, target);

    const session = await client.newSession();
    const first = await session.send("My name is Priya and I'll be travelling with my cat, Miso.");
    await session.send('What is the weight limit for Miso in the cabin?');
    const last = await session.send('Quick check — what did I say my cat is called?');
    const otherSession = await (
      await client.newSession()
    ).send('Quick check — what did I say my cat is called?');

    expect(first.output).toBe(FOLLOW_UP_REPLY);
    expect(last.output).toContain('Miso');
    expect(otherSession.output).toBe(UNKNOWN_MESSAGE_REPLY);
  });

  test('an unknown workspace reads as missing; onboarding is marked complete once', async ({
    request,
    mockUrl,
  }) => {
    const target = anythingLlmTarget(mockUrl, { workspace: uniqueWorkspace(), api_key_env: KEY_ENV });
    const admin = new AnythingLlmAdmin(request, target);
    await admin.authenticate();
    expect(await admin.findWorkspace()).toBeNull(); // AnythingLLM answers 200 with `workspace: []`
    await expect(admin.ensureCorpus(corpusDocuments())).rejects.toThrow(/does not exist/);

    expect(await admin.ensureOnboardingComplete()).toBe('marked complete');
    expect(await admin.ensureOnboardingComplete()).toBe('already complete');
  });

  test('a wrong API key is refused with an actionable error', async ({ request, mockUrl }) => {
    process.env.AI_EVAL_UNIT_WRONG_KEY = 'not-the-key';
    const target = anythingLlmTarget(mockUrl, { api_key_env: 'AI_EVAL_UNIT_WRONG_KEY' });
    await expect(new AnythingLlmAdmin(request, target).authenticate()).rejects.toThrow(
      /AI_EVAL_UNIT_WRONG_KEY is not a valid API key/,
    );
  });

  test('stored documents are recognised by title or by file name', () => {
    expect(
      documentName({
        docpath: 'custom-documents/baggage-policy.md-4c3a5c2e-1b2c-4d5e-8f90-123456789abc.json',
      }),
    ).toBe('baggage-policy.md');
    expect(documentName({ docpath: 'custom-documents/x.json', metadata: '{"title":"pets.md"}' })).toBe(
      'pets.md',
    );
    expect(documentName({ docpath: null })).toBeNull();
  });
});
