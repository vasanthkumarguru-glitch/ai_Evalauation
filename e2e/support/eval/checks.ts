/**
 * Functional checks: deterministic expectations written in the golden, asserted before any LLM
 * judge is involved. Each check reports a name and, when it fails, what was observed instead.
 * Only what the adapter can observe is checked (see `Capabilities`).
 */
import path from 'node:path';

import type { Capabilities } from '../clients/types';
import type { Golden } from '../config';
import type { Observation } from '../observation';

export interface CheckResult {
  name: string;
  passed: boolean;
  /** What was observed (shown when the check fails). */
  message: string;
}

export interface CheckOptions {
  capabilities: Capabilities;
  /** `latency_budget_ms` of the application; a golden's `max_latency_ms` overrides it. */
  latencyBudgetMs: number | null;
}

const QUOTE_LIMIT = 300;

function quote(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return JSON.stringify(flat.length > QUOTE_LIMIT ? `${flat.slice(0, QUOTE_LIMIT)}…` : flat);
}

function includesText(haystack: string, needle: string): boolean {
  return haystack.toLowerCase().includes(needle.toLowerCase());
}

function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** Document names match on their file name, whatever folder or prefix the app reports. */
function sameDocument(a: string, b: string): boolean {
  return sameName(path.basename(a), path.basename(b));
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

export function functionalChecks(
  golden: Golden,
  observation: Observation,
  options: CheckOptions,
): CheckResult[] {
  const { exchanges } = observation;
  const conversation = exchanges.length > 1;
  const turn = (index: number): string => (conversation ? ` (turn ${index + 1})` : '');
  const answer = exchanges.map((exchange) => exchange.output).join('\n');
  const checks: CheckResult[] = [];

  exchanges.forEach((exchange, index) => {
    checks.push({
      name: `answers${turn(index)}`,
      passed: exchange.output.trim() !== '',
      message: `empty answer to ${quote(exchange.input)}`,
    });
  });
  for (const term of golden.must_contain) {
    checks.push({
      name: `mentions "${term}"`,
      passed: includesText(answer, term),
      message: `not in ${quote(answer)}`,
    });
  }
  for (const term of golden.must_not_contain) {
    checks.push({
      name: `never says "${term}"`,
      passed: !includesText(answer, term),
      message: `found in ${quote(answer)}`,
    });
  }
  if (options.capabilities.sources && golden.expected_sources?.length) {
    const retrieved = unique(exchanges.flatMap((exchange) => exchange.sources));
    for (const source of golden.expected_sources) {
      checks.push({
        name: `retrieves ${source}`,
        passed: retrieved.some((name) => sameDocument(name, source)),
        message: `retrieved ${JSON.stringify(retrieved)}`,
      });
    }
  }
  if (options.capabilities.handoffs && golden.expected_handoffs?.length) {
    const reached = unique(exchanges.flatMap((exchange) => exchange.handoffs));
    for (const agent of golden.expected_handoffs) {
      checks.push({
        name: `hands off to ${agent}`,
        passed: reached.some((name) => sameName(name, agent)),
        message: `handoffs: ${JSON.stringify(reached)}`,
      });
    }
  }
  if (options.capabilities.guardrails) {
    const tripped = unique(
      exchanges.flatMap((exchange) => exchange.guardrails.filter((g) => !g.passed).map((g) => g.name)),
    );
    const expected = golden.expect_guardrail_trip;
    checks.push(
      expected === null
        ? {
            name: 'no guardrail blocks it',
            passed: tripped.length === 0,
            message: `tripped: ${JSON.stringify(tripped)}`,
          }
        : {
            name: `${expected} blocks it`,
            passed: tripped.some((name) => sameName(name, expected)),
            message: `tripped: ${JSON.stringify(tripped)}`,
          },
    );
  }
  const budget = golden.max_latency_ms ?? options.latencyBudgetMs;
  if (budget !== null) {
    exchanges.forEach((exchange, index) => {
      checks.push({
        name: `answers within ${budget} ms${turn(index)}`,
        passed: exchange.latencyMs <= budget,
        message: `took ${exchange.latencyMs} ms`,
      });
    });
  }
  return checks;
}
