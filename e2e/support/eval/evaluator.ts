/**
 * Client of the local scoring service (`ai-eval serve`, started by Playwright's webServer in inline
 * mode). Responses are checked against the exported contract.
 */
import type { APIRequestContext } from '@playwright/test';

import type { ResolvedRun } from '../config';
import type { EvaluateRequest, EvaluateResponse, HealthResponse } from '../eval-api.types';
import { checkContract } from './contract';

export class EvalServiceError extends Error {
  override name = 'EvalServiceError';
}

/** Base URL of the scoring service configured in `execution.service`. */
export function serviceUrl(run: ResolvedRun): string {
  const { host, port } = run.config.execution.service;
  return `http://${host.includes(':') ? `[${host}]` : host}:${port}/`;
}

export class EvalService {
  constructor(
    private readonly request: APIRequestContext,
    private readonly timeoutMs: number,
  ) {}

  async health(): Promise<HealthResponse> {
    const response = await this.request.get('health');
    if (!response.ok()) throw new EvalServiceError(`eval service health check: HTTP ${response.status()}`);
    return checkContract('HealthResponse', await response.json());
  }

  /**
   * Fails when the running service scores a different config than this run uses, e.g. a service
   * left running locally (`reuseExistingServer`) from another profile.
   */
  async expectSameConfig(run: ResolvedRun): Promise<void> {
    const health = await this.health();
    if (health.config_path !== run.config_path) {
      throw new EvalServiceError(
        `The eval service on ${serviceUrl(run)} scores ${health.config_path}, but this run uses ` +
          `${run.config_path}. Stop that service (or give this profile its own execution.service.port).`,
      );
    }
  }

  async evaluate(body: EvaluateRequest): Promise<EvaluateResponse> {
    const response = await this.request.post('v1/evaluate', { data: body, timeout: this.timeoutMs });
    if (!response.ok()) {
      const detail = await response.text().catch(() => '');
      throw new EvalServiceError(
        `eval service: HTTP ${response.status()} for golden '${body.golden_id}': ${detail}`,
      );
    }
    return checkContract('EvaluateResponse', await response.json());
  }
}
