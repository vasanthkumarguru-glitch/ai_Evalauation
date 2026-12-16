/**
 * `test` and `expect` for the evaluation specs, with the framework's fixtures.
 *
 * Worker-scoped (set up once per worker process; each worker serves one project):
 *   evalRun       the resolved config (resolved and validated once by the runner)
 *   appUnderTest  application type, interface and target of the current project
 *   appRequest    API request context for the target, with its auth headers
 *   evalService   client of the scoring service (null in capture_only mode)
 *   captureSink   where answers are captured for offline re-scoring (null when capture is off)
 * Test-scoped:
 *   appClient     API client of the target; every `newSession()` is a fresh conversation
 *   chatUi        page object of the target's web UI (UI projects)
 *   quality       functional checks and DeepEval metrics for the observed answers
 */
import { type APIRequestContext, test as base } from '@playwright/test';

import { type AppClient, authHeaders, createAppClient, type Target } from './clients/index';
import { asBaseUrl } from './clients/http';
import { type AppType, type Interface, loadEvalConfig, type ResolvedRun } from './config';
import { fromRepoRoot } from './env';
import { CaptureSink, captureFile } from './eval/capture';
import { EvalService, serviceUrl } from './eval/evaluator';
import { expect } from './eval/matchers';
import { Quality } from './eval/quality';
import { type ChatUi, chatUiFor } from './pages/index';
import { isProjectMetadata } from './projects';
import { currentRunId } from './run';

export interface AppUnderTest {
  app: AppType;
  iface: Interface;
  target: Target;
  latencyBudgetMs: number | null;
}

interface WorkerFixtures {
  evalRun: ResolvedRun;
  appUnderTest: AppUnderTest;
  appRequest: APIRequestContext;
  evalService: EvalService | null;
  captureSink: CaptureSink | null;
}

interface TestFixtures {
  appClient: AppClient;
  chatUi: ChatUi;
  quality: Quality;
}

export const test = base.extend<TestFixtures, WorkerFixtures>({
  evalRun: [
    async ({}, use) => {
      await use(loadEvalConfig());
    },
    { scope: 'worker' },
  ],

  appUnderTest: [
    async ({ evalRun }, use, workerInfo) => {
      const { metadata, name } = workerInfo.project;
      if (!isProjectMetadata(metadata)) {
        throw new Error(`project '${name}' is not an evaluation project (it has no app/interface metadata)`);
      }
      const config = evalRun.config.applications[metadata.app];
      if (!config?.enabled)
        throw new Error(`application '${metadata.app}' is disabled in ${evalRun.config_path}`);
      await use({
        app: metadata.app,
        iface: metadata.interface,
        target: config.target,
        latencyBudgetMs: config.latency_budget_ms,
      });
    },
    { scope: 'worker' },
  ],

  appRequest: [
    async ({ playwright, appUnderTest }, use) => {
      const { target } = appUnderTest;
      const request = await playwright.request.newContext({
        baseURL: asBaseUrl(target.api_url),
        extraHTTPHeaders: authHeaders(target),
      });
      await use(request);
      await request.dispose();
    },
    { scope: 'worker' },
  ],

  evalService: [
    async ({ playwright, evalRun }, use) => {
      const { execution } = evalRun.config;
      if (execution.mode === 'capture_only') {
        await use(null);
        return;
      }
      const request = await playwright.request.newContext({ baseURL: serviceUrl(evalRun) });
      const service = new EvalService(request, execution.test_timeout_ms);
      await service.expectSameConfig(evalRun);
      await use(service);
      await request.dispose();
    },
    { scope: 'worker' },
  ],

  captureSink: [
    async ({ evalRun }, use, workerInfo) => {
      const { capture } = evalRun.config.execution;
      const file = captureFile(
        fromRepoRoot(capture.dir),
        currentRunId(),
        workerInfo.project.name,
        workerInfo.workerIndex,
      );
      await use(capture.enabled ? new CaptureSink(file, capture.redact_pii) : null);
    },
    { scope: 'worker' },
  ],

  appClient: async ({ appUnderTest, appRequest }, use) => {
    await use(createAppClient(appUnderTest.target, appRequest));
  },

  chatUi: async ({ page, appUnderTest, appRequest }, use) => {
    await use(chatUiFor(page, appUnderTest.target, appRequest));
  },

  quality: async ({ evalRun, appUnderTest, appClient, evalService, captureSink }, use, testInfo) => {
    await use(
      new Quality({
        app: appUnderTest.app,
        iface: appUnderTest.iface,
        capabilities: appClient.capabilities,
        latencyBudgetMs: appUnderTest.latencyBudgetMs,
        service: evalService,
        captures: captureSink,
        redactPii: evalRun.config.execution.capture.redact_pii,
        runId: currentRunId(),
        testInfo,
      }),
    );
  },
});

export { expect };
