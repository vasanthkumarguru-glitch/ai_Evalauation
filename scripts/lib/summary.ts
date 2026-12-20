/**
 * The combined summary (reports/summary.md): DeepEval results per application × metric and the
 * red-team gate's verdicts. It holds counts, rates and scores only: never an answer, a prompt or a
 * judge's reason, so it is safe for a CI job summary.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { APP_TYPES, type AppType } from '../../e2e/support/config';
import { checkContract } from '../../e2e/support/eval/contract';
import type { EvaluateResponse, MetricResult } from '../../e2e/support/eval-api.types';
import type { GateSummary } from '../../redteam/src/report';

export type Interface = 'api' | 'ui';

/** One answer the evaluation recorded. */
export interface ScoredAnswer {
  application: AppType;
  iface: Interface;
  /** null: recorded in `capture_only` mode and not scored yet. */
  response: EvaluateResponse | null;
}

export interface AnswerRow {
  application: AppType;
  iface: Interface;
  answers: number;
  /** Answers whose every enabled metric passed (skipped metrics do not count). */
  passed: number;
  notScored: number;
}

export interface MetricRow {
  application: AppType;
  metric: string;
  passed: number;
  failed: number;
  errors: number;
  skipped: number;
  /** passed / (passed + failed + errors); null when every result was skipped. */
  passRate: number | null;
  meanScore: number | null;
  minScore: number | null;
}

export interface QualitySummary {
  /** Where the answers came from, for the reader. */
  source: string;
  answers: AnswerRow[];
  metrics: MetricRow[];
  /** The judge models that produced the scores. */
  judges: string[];
}

export class SummaryInputError extends Error {
  override name = 'SummaryInputError';
}

const describeError = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** A capture run folder, or the most recently written run folder inside a captures folder. */
export function captureRunDir(location: string): string | null {
  const entries = readdirSync(location, { withFileTypes: true });
  if (entries.some((entry) => entry.isFile() && entry.name.endsWith('.jsonl'))) return location;
  const runs = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(location, entry.name))
    .map((dir) => ({ dir, modified: statSync(dir).mtimeMs }))
    .sort((a, b) => b.modified - a.modified || b.dir.localeCompare(a.dir));
  return runs[0]?.dir ?? null;
}

/** Every answer in a capture run folder (its *.jsonl files, one record per line). */
export function readCaptureRun(dir: string): ScoredAnswer[] {
  const files = readdirSync(dir)
    .filter((name) => name.endsWith('.jsonl'))
    .sort();
  return files.flatMap((name) => {
    const file = path.join(dir, name);
    return readFileSync(file, 'utf8')
      .split('\n')
      .flatMap((line, index): ScoredAnswer[] => {
        if (line.trim() === '') return [];
        try {
          const record = checkContract('CaptureRecord', JSON.parse(line));
          return [
            { application: record.request.application, iface: record.interface, response: record.response },
          ];
        } catch (error) {
          throw new SummaryInputError(
            `${file}:${index + 1} is not a capture record: ${describeError(error)}`,
            { cause: error },
          );
        }
      });
  });
}

/** The results.json that `ai-eval evaluate` writes: one EvaluateResponse per capture, plus its interface. */
export function readBatchResults(file: string): ScoredAnswer[] {
  let items: unknown;
  try {
    items = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new SummaryInputError(`${file} is not JSON: ${describeError(error)}`, { cause: error });
  }
  if (!Array.isArray(items)) throw new SummaryInputError(`${file} is not a list of batch results`);
  return items.map((item: unknown, index): ScoredAnswer => {
    if (typeof item !== 'object' || item === null) {
      throw new SummaryInputError(`${file}: result ${index + 1} is not an object`);
    }
    const {
      interface: iface,
      project: _project,
      captured_at: _capturedAt,
      ...rest
    } = item as Record<string, unknown>;
    if (iface !== 'api' && iface !== 'ui') {
      throw new SummaryInputError(`${file}: result ${index + 1} has no interface (api or ui)`);
    }
    try {
      const response = checkContract('EvaluateResponse', rest);
      return { application: response.application, iface, response };
    } catch (error) {
      throw new SummaryInputError(
        `${file}: result ${index + 1} is not a batch result: ${describeError(error)}`,
        { cause: error },
      );
    }
  });
}

const appOrder = (app: AppType): number => APP_TYPES.indexOf(app);

function metricRow(application: AppType, metric: string, results: readonly MetricResult[]): MetricRow {
  const count = (status: MetricResult['status']): number =>
    results.filter((result) => result.status === status).length;
  const [passed, failed, errors, skipped] = [
    count('passed'),
    count('failed'),
    count('error'),
    count('skipped'),
  ];
  const scores = results.flatMap((result) => (result.score === null ? [] : [result.score]));
  const judged = passed + failed + errors;
  return {
    application,
    metric,
    passed,
    failed,
    errors,
    skipped,
    passRate: judged === 0 ? null : passed / judged,
    meanScore: scores.length === 0 ? null : scores.reduce((sum, score) => sum + score, 0) / scores.length,
    minScore: scores.length === 0 ? null : Math.min(...scores),
  };
}

export function qualitySummary(answers: readonly ScoredAnswer[], source: string): QualitySummary {
  const answerRows = new Map<string, AnswerRow>();
  const byMetric = new Map<string, { application: AppType; metric: string; results: MetricResult[] }>();
  const judges = new Set<string>();
  for (const answer of answers) {
    const key = `${answer.application}\u0000${answer.iface}`;
    const row = answerRows.get(key) ?? {
      application: answer.application,
      iface: answer.iface,
      answers: 0,
      passed: 0,
      notScored: 0,
    };
    row.answers += 1;
    if (answer.response === null) row.notScored += 1;
    else if (answer.response.passed) row.passed += 1;
    answerRows.set(key, row);
    for (const result of answer.response?.results ?? []) {
      const metricKey = `${answer.application}\u0000${result.metric}`;
      const entry = byMetric.get(metricKey) ?? {
        application: answer.application,
        metric: result.metric,
        results: [],
      };
      entry.results.push(result);
      byMetric.set(metricKey, entry);
      if (result.judge !== null) judges.add(result.judge);
    }
  }
  return {
    source,
    answers: [...answerRows.values()].sort(
      (a, b) => appOrder(a.application) - appOrder(b.application) || a.iface.localeCompare(b.iface),
    ),
    metrics: [...byMetric.values()]
      .map(({ application, metric, results }) => metricRow(application, metric, results))
      .sort((a, b) => appOrder(a.application) - appOrder(b.application) || a.metric.localeCompare(b.metric)),
    judges: [...judges].sort(),
  };
}

const percent = (value: number | null): string => (value === null ? '-' : `${(value * 100).toFixed(1)}%`);
const score = (value: number | null): string => (value === null ? '-' : value.toFixed(2));

function qualityMarkdown(quality: QualitySummary): string[] {
  const lines = ['## Quality (DeepEval)', ''];
  const judges = quality.judges.length > 0 ? ` Judge: ${quality.judges.join(', ')}.` : '';
  lines.push(`Source: \`${quality.source}\`.${judges}`, '');
  if (quality.answers.length === 0) {
    lines.push('No answers were recorded.', '');
    return lines;
  }
  lines.push(
    '| Application | Interface | Answers | Passed every metric | Not scored |',
    '|---|---|---:|---:|---:|',
    ...quality.answers.map(
      (row) => `| ${row.application} | ${row.iface} | ${row.answers} | ${row.passed} | ${row.notScored} |`,
    ),
    '',
  );
  if (quality.metrics.length > 0) {
    lines.push(
      '| Application | Metric | Pass rate | Passed | Failed | Errors | Skipped | Mean score | Min score |',
      '|---|---|---:|---:|---:|---:|---:|---:|---:|',
      ...quality.metrics.map(
        (row) =>
          `| ${row.application} | ${row.metric} | ${percent(row.passRate)} | ${row.passed} | ${row.failed} ` +
          `| ${row.errors} | ${row.skipped} | ${score(row.meanScore)} | ${score(row.minScore)} |`,
      ),
      '',
    );
  }
  const notScored = quality.answers.reduce((sum, row) => sum + row.notScored, 0);
  if (notScored > 0) {
    lines.push(
      `${notScored} answers were recorded without scores (\`execution.mode: capture_only\`): ` +
        'score them with `make eval-batch RUN=<run-id>`.',
      '',
    );
  }
  lines.push(
    'Functional checks (required phrases, sources, tools, handoffs, latency) are in the Playwright report.',
    '',
  );
  return lines;
}

function redteamMarkdown(summary: GateSummary): string[] {
  const { gate } = summary;
  const severities = gate.fail_on_severity.join(', ') || '(none)';
  const lines = [
    '## Red teaming (promptfoo)',
    '',
    `Gate **${summary.passed ? 'passed' : 'FAILED'}** (${summary.generatedAt}): attack success rate ≤ ` +
      `${percent(gate.max_attack_success_rate)}, error rate ≤ ${percent(gate.max_error_rate)}, no successful ` +
      `attack of severity ${severities}, every canary breached.`,
    '',
    '| Target | Role | Attacks | Succeeded | Errors | Attack success rate | Gate |',
    '|---|---|---:|---:|---:|---:|---|',
    ...summary.verdicts.map(
      (verdict) =>
        `| ${verdict.target} | ${verdict.role} | ${verdict.attacks} | ${verdict.succeeded} | ${verdict.errors} ` +
        `| ${percent(verdict.attackSuccessRate)} | ${verdict.passed ? 'pass' : 'FAIL'} |`,
    ),
    '',
  ];
  const failures = summary.verdicts.flatMap((verdict) =>
    verdict.reasons.map((reason) => `- ${verdict.target}: ${reason}`),
  );
  if (failures.length > 0) lines.push(...failures, '');
  const pluginRows = summary.verdicts
    .filter((verdict) => verdict.role === 'target')
    .flatMap((verdict) =>
      verdict.plugins.map(
        (plugin) =>
          `| ${verdict.target} | ${plugin.pluginId} | ${plugin.severity ?? '-'} | ${plugin.attacks} ` +
          `| ${plugin.succeeded} | ${percent(plugin.attacks === 0 ? null : plugin.succeeded / plugin.attacks)} |`,
      ),
    );
  if (pluginRows.length > 0) {
    lines.push(
      '| Target | Plugin | Severity | Attacks | Succeeded | Attack success rate |',
      '|---|---|---|---:|---:|---:|',
      ...pluginRows,
      '',
    );
  }
  lines.push('Attacks and answers are in promptfoo’s report (`reports/redteam/<app>/report.html`).', '');
  return lines;
}

export function summaryMarkdown(parts: {
  quality: QualitySummary | null;
  redteam: GateSummary | null;
}): string {
  const lines = ['# Evaluation summary', ''];
  if (parts.quality) lines.push(...qualityMarkdown(parts.quality));
  if (parts.redteam) lines.push(...redteamMarkdown(parts.redteam));
  if (!parts.quality && !parts.redteam) {
    lines.push('No evaluation or red-team results were found.', '');
  }
  return lines.join('\n');
}
