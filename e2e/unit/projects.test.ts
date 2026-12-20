import { expect, test } from '@playwright/test';

import { anythingLlmTargets, anythingLlmUiInstances } from '../support/clients/anythingllm.admin';
import { type ResolvedRun, resolveRun } from '../support/config';
import { goldensFor, testTags } from '../support/data/goldens';
import {
  ANYTHINGLLM_UI_STATE,
  anythingLlmUiSignIn,
  buildProjects,
  buildWebServers,
} from '../support/projects';
import { golden } from './builders';

// Resolved once per worker by the real Python resolver (`ai-eval resolve`).
const offline = resolveRun('config/eval.config.offline.yaml');

/** The offline profile with UI tests turned on for the agentic app (which then needs a UI URL). */
function withAgenticUi(run: ResolvedRun): ResolvedRun {
  const agentic = run.config.applications.agentic;
  if (agentic?.target.adapter !== 'chatkit') throw new Error('expected a chatkit target for the agentic app');
  const target = { ...agentic.target, ui_url: 'http://localhost:3000' };
  const applications = {
    ...run.config.applications,
    agentic: { ...agentic, target, interfaces: { api: true, ui: true } },
  };
  return { ...run, config: { ...run.config, applications } };
}

/** The offline profile with UI tests turned on for the RAG app. */
function withRagUi(run: ResolvedRun): ResolvedRun {
  const rag = run.config.applications.rag;
  if (rag === null) throw new Error('expected a rag application');
  const applications = { ...run.config.applications, rag: { ...rag, interfaces: { api: true, ui: true } } };
  return { ...run, config: { ...run.config, applications } };
}

test.describe('projects follow the config flags', () => {
  test('one project per enabled application × interface, after the AnythingLLM setup', () => {
    const projects = buildProjects(offline, {});
    expect(projects.map((project) => project.name)).toEqual([
      'setup-anythingllm',
      'agentic-api',
      'rag-api',
      'chatbot-api',
    ]);
    // AnythingLLM's SQLite times out under concurrent setup writes.
    expect(projects[0]).toMatchObject({ name: 'setup-anythingllm', fullyParallel: false });
    expect(projects.find((project) => project.name === 'rag-api')).toMatchObject({
      testDir: 'e2e/tests/rag',
      testMatch: '**/*.api.spec.ts',
      retries: 0,
      dependencies: ['setup-anythingllm'],
      metadata: { app: 'rag', interface: 'api' },
      use: { baseURL: 'http://127.0.0.1:4010/' },
    });
    expect(projects.find((project) => project.name === 'agentic-api')?.dependencies).toEqual([]);
  });

  test('a disabled application gets no project', () => {
    const withoutRag = { ...offline, plan: { ...offline.plan, rag: null } };
    expect(buildProjects(withoutRag, {}).map((project) => project.name)).toEqual([
      'setup-anythingllm',
      'agentic-api',
      'chatbot-api',
    ]);
    const agenticOnly = { ...offline, plan: { ...offline.plan, rag: null, chatbot: null } };
    expect(buildProjects(agenticOnly, {}).map((project) => project.name)).toEqual(['agentic-api']);
  });

  test('an enabled UI interface adds a browser project on the UI URL', () => {
    const project = buildProjects(withAgenticUi(offline), {}).find(
      (candidate) => candidate.name === 'agentic-ui',
    );
    expect(project).toMatchObject({
      testMatch: '**/*.ui.spec.ts',
      metadata: { app: 'agentic', interface: 'ui' },
      use: { baseURL: 'http://localhost:3000/', trace: 'retain-on-failure', defaultBrowserType: 'chromium' },
    });
    expect(project?.use?.storageState).toBeUndefined();
  });

  test('AnythingLLM UI projects reuse the signed-in state when the UI has a password', () => {
    const env = { ANYTHINGLLM_PASSWORD: 'secret' };
    const project = buildProjects(withRagUi(offline), env).find((candidate) => candidate.name === 'rag-ui');
    expect(project?.use?.storageState).toBe(ANYTHINGLLM_UI_STATE);
    expect(anythingLlmUiSignIn(withRagUi(offline), env)).toEqual({
      url: 'http://127.0.0.1:4010/',
      password: 'secret',
    });
    expect(anythingLlmUiSignIn(withRagUi(offline), {})).toBeNull();
    expect(anythingLlmUiSignIn(offline, env)).toBeNull(); // no AnythingLLM UI project
  });

  test('onboarding is finished only on AnythingLLM instances that run UI tests', () => {
    expect(anythingLlmUiInstances(withRagUi(offline)).map((target) => target.api_url)).toEqual([
      'http://127.0.0.1:4010',
    ]);
    expect(anythingLlmUiInstances(offline)).toEqual([]);
  });
});

test.describe('web servers', () => {
  test('the scoring service in inline mode, and the mock when a target points at it', () => {
    const servers = buildWebServers(offline, {});
    expect(servers.map((server) => server.name)).toEqual(['eval-engine', 'mock-server']);
    expect(servers[0]).toMatchObject({
      command: 'uv run --quiet --directory eval-engine ai-eval serve "config/eval.config.offline.yaml"',
      url: 'http://127.0.0.1:8788/health',
    });
    expect(servers[1]).toMatchObject({
      command: 'npx tsx sample-apps/mock-server/server.ts --host 127.0.0.1 --port 4010',
      url: 'http://127.0.0.1:4010/health',
    });
  });

  test('no scoring service in capture_only mode, and no mock when no target uses it', () => {
    const execution = { ...offline.config.execution, mode: 'capture_only' as const };
    const captureOnly = { ...offline, config: { ...offline.config, execution } };
    expect(buildWebServers(captureOnly, { MOCK_SERVER_URL: 'http://127.0.0.1:9999' })).toEqual([]);
  });
});

test.describe('goldens and tags', () => {
  test('tests are tagged with the app, the interface and the golden tags', () => {
    expect(testTags('rag', 'ui', golden({ tags: ['smoke', 'ui', 'baggage', 'smoke'] }))).toEqual([
      '@rag',
      '@ui',
      '@smoke',
      '@baggage',
    ]);
  });

  test('the browser runs only the critical journeys (goldens tagged ui)', () => {
    const api = goldensFor('rag', 'api').map((candidate) => candidate.id);
    const ui = goldensFor('rag', 'ui');
    expect(ui.length).toBeGreaterThan(0);
    expect(ui.length).toBeLessThan(api.length);
    expect(ui.every((candidate) => candidate.tags.includes('ui'))).toBe(true);
    expect(api).toEqual(expect.arrayContaining(ui.map((candidate) => candidate.id)));
  });

  test('each AnythingLLM workspace is prepared once', () => {
    expect(anythingLlmTargets(offline).map((target) => [target.workspace, target.mode])).toEqual([
      ['acme-air', 'query'],
      ['acme-air-assistant', 'chat'],
    ]);
  });
});
