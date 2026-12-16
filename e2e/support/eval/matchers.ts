/**
 * Custom matchers with readable failures, used with `expect.soft` so one run shows every failing
 * metric and check:
 *
 *   faithfulness 0.62 < 0.80 — The answer claims a $90 fee, the policy says $75.
 */
import { expect as baseExpect } from '@playwright/test';

import type { MetricResult } from '../eval-api.types';
import type { CheckResult } from './checks';

function score(value: number): string {
  return value.toFixed(2);
}

/** One line per metric result, used for failures and for the test's annotations. */
export function describeMetric(result: MetricResult): string {
  const { metric, threshold } = result;
  switch (result.status) {
    case 'passed':
      return `${metric} ${result.score === null ? '' : `${score(result.score)} `}≥ ${score(threshold)}`;
    case 'skipped':
      return `${metric} skipped: ${result.reason ?? 'not applicable'}`;
    case 'error':
      return `${metric} could not be scored: ${result.error ?? 'unknown error'}`;
    case 'failed': {
      const repeats = result.scores.length > 1 ? ` (runs: ${result.scores.map(score).join(', ')})` : '';
      const verdict =
        result.score === null
          ? 'failed'
          : result.score < threshold
            ? `${score(result.score)} < ${score(threshold)}`
            : `${score(result.score)} failed (threshold ${score(threshold)}, strict mode)`;
      return `${metric} ${verdict}${repeats} — ${result.reason ?? 'no reason given'}`;
    }
  }
}

export const expect = baseExpect.extend({
  /** Passes for passed and skipped (not applicable) metrics; fails for failed and errored ones. */
  toPassMetric(result: MetricResult) {
    return {
      pass: result.status === 'passed' || result.status === 'skipped',
      message: () => describeMetric(result),
      name: 'toPassMetric',
      expected: `≥ ${score(result.threshold)}`,
      actual: result.score,
    };
  },

  toPassCheck(check: CheckResult) {
    return {
      pass: check.passed,
      message: () => (check.passed ? `${check.name}: passed` : `${check.name} ✗ ${check.message}`),
      name: 'toPassCheck',
    };
  },
});
