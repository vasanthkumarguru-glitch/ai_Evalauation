/**
 * Playwright projects and web servers, derived from the resolved eval config.
 *
 * Only enabled applications (level-1 flags) × enabled interfaces get a project, so a disabled
 * application costs nothing: no project, no spec loaded, no request sent. Projects are named
 * `<app>-<interface>` (agentic-api, rag-ui, ...) and select their specs by file name.
 */
import path from 'node:path';

import { devices, type PlaywrightTestConfig } from '@playwright/test';

import { ANYTHINGLLM_PASSWORD_ENV } from './clients/anythingllm.admin';
import { asBaseUrl } from './clients/http';
import type { Target } from './clients/index';
import { type AppType, enabledApplications, type Interface, INTERFACES, type ResolvedRun } from './config';
import { REPO_ROOT, fromRepoRoot, isCI } from './env';
import { serviceUrl } from './eval/evaluator';

/** A project as `defineConfig` takes it (with Playwright's built-in `use` options typed). */
export type Project = NonNullable<PlaywrightTestConfig['projects']>[number];
type WebServer = Exclude<NonNullable<PlaywrightTestConfig['webServer']>, readonly unknown[]>;

export const ANYTHINGLLM_SETUP = 'setup-anythingllm';
export const DEFAULT_MOCK_SERVER_URL = 'http://127.0.0.1:4010';
/** Saved browser state of the AnythingLLM UI after signing in (only for password-protected instances). */
export const ANYTHINGLLM_UI_STATE = fromRepoRoot('playwright/.auth/anythingllm-ui.json');

export interface ProjectMetadata {
  app: AppType;
  interface: Interface;
}

export function isProjectMetadata(value: unknown): value is ProjectMetadata {
  if (typeof value !== 'object' || value === null) return false;
  const { app, interface: iface } = value as Record<string, unknown>;
  return (app === 'agentic' || app === 'rag' || app === 'chatbot') && (iface === 'api' || iface === 'ui');
}

export function projectName(app: AppType, iface: Interface): string {
  return `${app}-${iface}`;
}

/** The web UI base URL of a target (validated in the config: UI tests need one). */
export function uiUrl(target: Target): string {
  switch (target.adapter) {
    case 'anythingllm':
      return target.ui_url ?? target.api_url;
    case 'chatkit':
      if (target.ui_url === null) throw new Error('UI tests of a chatkit target need target.ui_url');
      return target.ui_url;
    case 'http_json':
      throw new Error('the http_json adapter has no UI; set interfaces.ui to no');
  }
}

/**
 * The AnythingLLM UI the setup project signs in to: only when `ANYTHINGLLM_PASSWORD` is set and an
 * enabled application runs UI tests against AnythingLLM (one password-protected instance per run).
 */
export function anythingLlmUiSignIn(
  run: ResolvedRun,
  env: NodeJS.ProcessEnv = process.env,
): { url: string; password: string } | null {
  const password = env[ANYTHINGLLM_PASSWORD_ENV];
  if (!password) return null;
  const target = enabledApplications(run)
    .map(({ app }) => run.config.applications[app])
    .find((config) => config?.interfaces.ui && config.target.adapter === 'anythingllm')?.target;
  return target ? { url: asBaseUrl(uiUrl(target)), password } : null;
}

function uiUse(target: Target, env: NodeJS.ProcessEnv): Project['use'] {
  const signedIn = target.adapter === 'anythingllm' && Boolean(env[ANYTHINGLLM_PASSWORD_ENV]);
  return {
    ...devices['Desktop Chrome'],
    baseURL: asBaseUrl(uiUrl(target)),
    // Evaluation projects never retry, so keep the trace of every failing UI test.
    trace: 'retain-on-failure',
    ...(signedIn ? { storageState: ANYTHINGLLM_UI_STATE } : {}),
  };
}

export function buildProjects(run: ResolvedRun, env: NodeJS.ProcessEnv = process.env): Project[] {
  const projects: Project[] = [];
  const apps = enabledApplications(run).flatMap(({ app }) => {
    const config = run.config.applications[app];
    return config ? [{ app, config }] : [];
  });

  if (apps.some(({ config }) => config.target.adapter === 'anythingllm')) {
    projects.push({
      name: ANYTHINGLLM_SETUP,
      testDir: 'e2e/tests/setup',
      testMatch: '**/anythingllm.setup.ts',
      // One step at a time: on a fresh instance, AnythingLLM's SQLite database times out under
      // concurrent writes, and the first step's API key is then reused by the others.
      fullyParallel: false,
      retries: 1,
      timeout: 600_000, // embedding the corpus on a cold instance takes a while
    });
  }

  for (const { app, config } of apps) {
    const { target } = config;
    for (const iface of INTERFACES.filter((candidate) => config.interfaces[candidate])) {
      const metadata: ProjectMetadata = { app, interface: iface };
      projects.push({
        name: projectName(app, iface),
        testDir: `e2e/tests/${app}`,
        testMatch: `**/*.${iface}.spec.ts`,
        // A retry would hide a flaky AI answer; measure flakiness with execution.repeat instead.
        retries: 0,
        timeout: run.config.execution.test_timeout_ms,
        dependencies: target.adapter === 'anythingllm' ? [ANYTHINGLLM_SETUP] : [],
        metadata,
        use: iface === 'api' ? { baseURL: asBaseUrl(target.api_url) } : uiUse(target, env),
      });
    }
  }
  return projects;
}

function quoted(value: string): string {
  return `"${value}"`;
}

/** The scoring service, started for inline mode with the same config file this run resolved. */
function evalEngineServer(run: ResolvedRun): WebServer {
  const relative = path.relative(REPO_ROOT, run.config_path);
  const config = relative.startsWith('..') ? run.config_path : relative.split(path.sep).join('/');
  return {
    name: 'eval-engine',
    command: `uv run --quiet --directory eval-engine ai-eval serve ${quoted(config)}`,
    url: `${serviceUrl(run)}health`,
    reuseExistingServer: !isCI,
    timeout: 180_000, // the first start may install the Python environment
    stdout: 'pipe',
    stderr: 'pipe',
    gracefulShutdown: { signal: 'SIGTERM', timeout: 10_000 },
  };
}

/** The offline replay server, started when an enabled target points at it (keyless self-test). */
function mockServer(run: ResolvedRun, env: NodeJS.ProcessEnv): WebServer | null {
  const mock = new URL(env.MOCK_SERVER_URL ?? DEFAULT_MOCK_SERVER_URL);
  const targets = enabledApplications(run).flatMap(({ app }) => run.config.applications[app]?.target ?? []);
  if (!targets.some((target) => new URL(target.api_url).origin === mock.origin)) return null;
  const host = mock.hostname.replace(/^\[(.*)\]$/, '$1');
  const port = mock.port || (mock.protocol === 'https:' ? '443' : '80');
  return {
    name: 'mock-server',
    command: `npx tsx sample-apps/mock-server/server.ts --host ${host} --port ${port}`,
    url: `${mock.origin}/health`,
    reuseExistingServer: !isCI,
    timeout: 60_000,
    stdout: 'pipe',
    stderr: 'pipe',
  };
}

export function buildWebServers(run: ResolvedRun, env: NodeJS.ProcessEnv = process.env): WebServer[] {
  const servers: WebServer[] = [];
  if (run.config.execution.mode === 'inline') servers.push(evalEngineServer(run));
  const mock = mockServer(run, env);
  if (mock) servers.push(mock);
  return servers;
}
