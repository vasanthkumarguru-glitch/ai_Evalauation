/**
 * Playwright drives the applications; the eval config decides what runs.
 *
 * Projects are generated from config/eval.config.yaml ($EVAL_CONFIG selects another profile): one
 * per enabled application × enabled interface (agentic-api, rag-ui, ...), plus setup-anythingllm
 * when an AnythingLLM workspace must be prepared first. Web servers: the DeepEval scoring service
 * (inline mode) and, for the offline profile, the mock replay server.
 *
 *   npx playwright test                         everything enabled in the config
 *   npx playwright test --project rag-api       one project
 *   npx playwright test --grep @smoke           the smoke subset (tags: @<app> @<interface> + golden tags)
 */
import path from 'node:path';

import { defineConfig } from '@playwright/test';

import { loadEvalConfig } from './e2e/support/config';
import { REPO_ROOT, isCI } from './e2e/support/env';
import { buildProjects, buildWebServers } from './e2e/support/projects';
import { currentRunId } from './e2e/support/run';

const run = loadEvalConfig();
const projects = buildProjects(run);
if (projects.length === 0) {
  throw new Error(`No application is enabled in ${run.config_path}: there is nothing to evaluate.`);
}

export default defineConfig({
  fullyParallel: true,
  forbidOnly: isCI,
  // Retries are set per project: evaluation projects never retry (a retry would hide a flaky answer).
  workers: isCI ? 2 : undefined,
  timeout: run.config.execution.test_timeout_ms,
  expect: { timeout: 15_000 },
  reporter: isCI
    ? [
        ['blob'],
        ['github'],
        ['junit', { outputFile: 'reports/junit/playwright.xml' }],
        ['html', { open: 'never' }],
        ['list'],
      ]
    : [['list'], ['html', { open: 'never' }]],
  use: {
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
  },
  projects,
  webServer: buildWebServers(run),
  metadata: {
    'eval run id': currentRunId(),
    'eval config': path.relative(REPO_ROOT, run.config_path),
    'scoring mode': run.config.execution.mode,
    judge: `${run.config.judge.provider}:${run.config.judge.model}`,
  },
});
