/**
 * The two assertion steps every spec runs after getting an answer:
 *
 *   expectFunctional    deterministic checks from the golden (soft: every failure is reported)
 *   expectMetricsToPass DeepEval scores from the eval service, one soft assertion per enabled metric
 *
 * Every answer is also captured for offline re-scoring, and the results are attached to the report.
 */
import type { TestInfo } from '@playwright/test';

import type { Capabilities } from '../clients/types';
import type { AppType, Golden } from '../config';
import type { CaptureRecord, EvaluateRequest, EvaluateResponse } from '../eval-api.types';
import type { Observation } from '../observation';
import type { CaptureSink } from './capture';
import { functionalChecks } from './checks';
import type { EvalService } from './evaluator';
import { describeMetric, expect } from './matchers';
import { redactDeep } from './redact';

export interface QualityContext {
  app: AppType;
  iface: 'api' | 'ui';
  capabilities: Capabilities;
  latencyBudgetMs: number | null;
  /** null in `capture_only` mode: answers are only recorded, `ai-eval evaluate` scores them later. */
  service: EvalService | null;
  /** null when `execution.capture.enabled` is off. */
  captures: CaptureSink | null;
  redactPii: boolean;
  runId: string;
  testInfo: TestInfo;
}

export class Quality {
  constructor(private readonly ctx: QualityContext) {}

  private async attachJson(name: string, value: unknown): Promise<void> {
    const body = JSON.stringify(this.ctx.redactPii ? redactDeep(value) : value, null, 2);
    await this.ctx.testInfo.attach(name, { body, contentType: 'application/json' });
  }

  /** Answered, must (not) contain, expected sources, handoffs and guardrails, latency budget. */
  async expectFunctional(golden: Golden, observation: Observation): Promise<void> {
    await this.attachJson('observation.json', observation);
    const checks = functionalChecks(golden, observation, {
      capabilities: this.ctx.capabilities,
      latencyBudgetMs: this.ctx.latencyBudgetMs,
    });
    for (const check of checks) expect.soft(check).toPassCheck();
  }

  /** Scores the answer with the application's enabled metrics; each failing metric fails the test. */
  async expectMetricsToPass(golden: Golden, observation: Observation): Promise<void> {
    const { testInfo } = this.ctx;
    const request: EvaluateRequest = {
      application: this.ctx.app,
      golden_id: golden.id,
      case: observation.case,
      run_id: this.ctx.runId,
      metadata: {
        project: testInfo.project.name,
        interface: this.ctx.iface,
        test: testInfo.titlePath.slice(1).join(' › '),
        retry: testInfo.retry,
      },
    };
    let response: EvaluateResponse | null = null;
    try {
      response = this.ctx.service ? await this.ctx.service.evaluate(request) : null;
    } finally {
      await this.capture(request, response); // also when scoring failed, so the answer can be re-scored
    }
    if (response === null) {
      testInfo.annotations.push({
        type: 'deepeval',
        description: 'capture_only: run `ai-eval evaluate` to score',
      });
      return;
    }
    await this.attachJson('deepeval.json', response);
    for (const result of response.results) {
      testInfo.annotations.push({ type: 'deepeval', description: describeMetric(result) });
      expect.soft(result).toPassMetric();
    }
  }

  private async capture(request: EvaluateRequest, response: EvaluateResponse | null): Promise<void> {
    if (this.ctx.captures === null) return;
    const record: CaptureRecord = {
      schema_version: 1,
      captured_at: new Date().toISOString(),
      interface: this.ctx.iface,
      project: this.ctx.testInfo.project.name,
      request,
      response,
    };
    const written = this.ctx.captures.write(record);
    await this.ctx.testInfo.attach('capture.json', {
      body: JSON.stringify(written, null, 2),
      contentType: 'application/json',
    });
  }
}
