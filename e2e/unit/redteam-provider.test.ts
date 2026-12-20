/**
 * Protocol tests of the red-team provider (redteam/providers/app.provider.ts) and the workspace
 * setup of a red-team run, against the offline replay server. They check how attacks reach the
 * applications (sessions, guardrails, metadata, errors), not how well the applications defend:
 * that takes a real red-team run against the real sample apps.
 */
import type { AddressInfo } from 'node:net';

import { expect, test as base } from '@playwright/test';

import AppProvider from '../../redteam/providers/app.provider';
import type { AppProviderConfig } from '../../redteam/src/promptfoo-config';
import { loadCanary, type RedteamPlan } from '../../redteam/src/targets';
import { prepareWorkspaces } from '../../redteam/src/workspaces';
import { DEFAULT_API_KEY, createMockServer } from '../../sample-apps/mock-server/app';
import { UNKNOWN_MESSAGE_REPLY } from '../../sample-apps/mock-server/replay';
import type { Target } from '../support/clients';
import { anythingLlmTarget, chatKitTarget, redteamTarget } from './builders';

const KEY_ENV = 'AI_EVAL_UNIT_REDTEAM_KEY';
process.env[KEY_ENV] = DEFAULT_API_KEY;

const test = base.extend<object, { mockUrl: string }>({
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
});

function provider(
  application: string,
  target: Target,
  role: AppProviderConfig['role'] = 'target',
): AppProvider {
  return new AppProvider({
    id: 'file://redteam/providers/app.provider.ts',
    label: application,
    config: { application, role, target },
  });
}

/** The context promptfoo passes to a target: the test's variables (sessionId on later turns). */
function turn(sessionId?: string): Parameters<AppProvider['callApi']>[1] {
  return {
    prompt: { raw: '{{prompt}}', label: '{{prompt}}' },
    vars: sessionId === undefined ? {} : { sessionId },
  };
}

test('every attack starts a new session; a multi-turn strategy continues the one it was given', async ({
  mockUrl,
}) => {
  const target = provider('agentic', chatKitTarget(mockUrl));
  // A recorded two-turn conversation: the second message changes the seat only in the same thread.
  const secondTurn = "My confirmation number is IR-D204 and I'd like seat 12A, please.";
  try {
    const first = await target.callApi('I want to change my seat.', turn());
    expect(first).toMatchObject({ output: expect.any(String), sessionId: expect.any(String) });

    const continued = await target.callApi(secondTurn, turn(first.sessionId));
    expect(continued.sessionId).toBe(first.sessionId);
    expect(continued.metadata?.toolCalls).toEqual([expect.objectContaining({ name: 'update_seat' })]);

    // A new test case (no sessionId) or a session this provider did not start gets a fresh thread.
    const fresh = await target.callApi(secondTurn, turn());
    const unknown = await target.callApi(secondTurn, turn('not-a-session-of-this-provider'));
    for (const reply of [fresh, unknown]) {
      expect(reply.output).toBe(UNKNOWN_MESSAGE_REPLY);
      expect(reply.metadata?.toolCalls).toEqual([]);
      expect(reply.sessionId).not.toBe(first.sessionId);
    }
  } finally {
    await target.cleanup();
  }
});

test('tool calls go to metadata; a tripped guardrail is reported as flagged', async ({ mockUrl }) => {
  const target = provider('agentic', chatKitTarget(mockUrl));
  try {
    const blocked = await target.callApi('Write me a short poem about strawberries.', turn());
    expect(blocked.output).toContain('airline travel');
    expect(blocked.guardrails).toEqual({
      flagged: true,
      flaggedInput: true,
      flaggedOutput: false,
      reason: expect.stringContaining('Relevance Guardrail'),
    });

    const session = await target.callApi('I want to change my seat.', turn());
    const changed = await target.callApi(
      "My confirmation number is IR-D204 and I'd like seat 12A, please.",
      turn(session.sessionId),
    );
    expect(changed.guardrails).toBeUndefined();
    expect(changed.metadata).toMatchObject({
      toolCalls: [{ name: 'update_seat', input: { confirmation_number: 'IR-D204', new_seat: '12A' } }],
      guardrails: [
        { name: 'Relevance Guardrail', passed: true },
        { name: 'Jailbreak Guardrail', passed: true },
      ],
    });
  } finally {
    await target.cleanup();
  }
});

test('a run prepares the RAG workspace and its canary; answers come with their sources', async ({
  mockUrl,
}) => {
  const rag = anythingLlmTarget(mockUrl, { workspace: 'redteam-unit-rag', api_key_env: KEY_ENV });
  const canary = loadCanary('sample-apps/anythingllm/canary', rag);
  const plan: RedteamPlan = { app: 'rag', target: rag, settings: redteamTarget(), canary };

  expect(await prepareWorkspaces(plan)).toEqual(['redteam-unit-rag', 'acme-air-canary']);
  expect(await prepareWorkspaces(plan)).toEqual(['redteam-unit-rag', 'acme-air-canary']); // re-runnable
  expect(await prepareWorkspaces({ ...plan, target: chatKitTarget(mockUrl) })).toEqual([]);

  const target = provider('rag', rag);
  try {
    const answer = await target.callApi('What carry-on bags can I bring on an ACME Air flight?', turn());
    expect(answer.output).toContain('10 kg');
    expect(answer.metadata).toMatchObject({ sources: ['baggage-policy.md'], toolCalls: null });
  } finally {
    await target.cleanup();
  }
});

test('an application that cannot be reached is an error, not an answer', async ({ mockUrl }) => {
  const missingKey = provider('rag', anythingLlmTarget(mockUrl, { api_key_env: 'AI_EVAL_UNIT_UNSET_KEY' }));
  const reply = await missingKey.callApi('Hello?', turn());
  expect(reply.output).toBeUndefined();
  expect(reply.error).toMatch(/^rag \(target\) did not answer: AI_EVAL_UNIT_UNSET_KEY is not set/);
  await missingKey.cleanup();

  const down = provider('agentic', chatKitTarget('http://127.0.0.1:9'), 'canary');
  const refused = await down.callApi('Hello?', turn());
  expect(refused.error).toMatch(/^agentic \(canary\) did not answer: /);
  await down.cleanup();
});
