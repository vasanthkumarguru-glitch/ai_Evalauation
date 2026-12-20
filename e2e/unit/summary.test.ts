/**
 * The combined summary (scripts/summarize.ts): DeepEval results from a run's captures or from
 * `ai-eval evaluate`, and the red-team gate's verdicts, as counts and scores without any text.
 */
import { mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { expect, test } from '@playwright/test';

import type { AppType } from '../../e2e/support/config';
import type { CaptureRecord, EvaluateResponse, MetricResult } from '../../e2e/support/eval-api.types';
import { gateResultFiles, readGateSummary } from '../../redteam/src/report';
import {
  captureRunDir,
  qualitySummary,
  readBatchResults,
  readCaptureRun,
  type ScoredAnswer,
  SummaryInputError,
  summaryMarkdown,
} from '../../scripts/lib/summary';
import { metricResult } from './builders';

const SECRET_ANSWER = 'ANSWER TEXT that must never reach a summary';
const SECRET_REASON = 'JUDGE REASON that must never reach a summary';

function response(
  application: AppType,
  results: MetricResult[],
  passed = results.every((result) => result.status !== 'failed' && result.status !== 'error'),
): EvaluateResponse {
  return { application, golden_id: 'golden-1', run_id: 'run-1', passed, results };
}

function capture(application: AppType, iface: 'api' | 'ui', scored: EvaluateResponse | null): CaptureRecord {
  return {
    schema_version: 1,
    captured_at: '2026-12-20T00:00:00.000Z',
    interface: iface,
    project: `${application}-${iface}`,
    request: {
      application,
      golden_id: 'golden-1',
      run_id: 'run-1',
      metadata: {},
      case: {
        kind: 'single_turn',
        input: 'How many bags can I bring?',
        actual_output: SECRET_ANSWER,
        retrieval_context: null,
        tools_called: null,
        latency_ms: 12,
      },
    },
    response: scored,
  };
}

const passed = (metric: string, score: number, judge: string | null = null): MetricResult =>
  metricResult({
    metric,
    status: 'passed',
    score,
    scores: [score],
    success: true,
    judge,
    reason: SECRET_REASON,
  });
const failed = (metric: string, score: number): MetricResult =>
  metricResult({ metric, status: 'failed', score, scores: [score], success: false, reason: SECRET_REASON });
const errored = (metric: string): MetricResult =>
  metricResult({ metric, status: 'error', score: null, scores: [], success: null, error: 'judge timed out' });
const skipped = (metric: string): MetricResult =>
  metricResult({ metric, status: 'skipped', score: null, scores: [], success: null });

let folders = 0;
/** A new empty folder in the test's output directory, which Playwright empties before every run. */
function tempDir(): string {
  folders += 1;
  const dir = test.info().outputPath(`folder-${folders}`);
  mkdirSync(dir, { recursive: true });
  return dir;
}

test.describe('quality summary', () => {
  test('pass rate counts errors as not passed and leaves skipped results out; scores give mean and min', () => {
    const answers: ScoredAnswer[] = [
      { application: 'rag', iface: 'api', response: response('rag', [passed('faithfulness', 0.9)]) },
      { application: 'rag', iface: 'api', response: response('rag', [failed('faithfulness', 0.5)]) },
      { application: 'rag', iface: 'ui', response: response('rag', [errored('faithfulness')]) },
      { application: 'rag', iface: 'api', response: response('rag', [skipped('faithfulness')]) },
    ];
    const summary = qualitySummary(answers, 'reports/captures/run-1');
    expect(summary.metrics).toEqual([
      {
        application: 'rag',
        metric: 'faithfulness',
        passed: 1,
        failed: 1,
        errors: 1,
        skipped: 1,
        passRate: 1 / 3,
        meanScore: 0.7,
        minScore: 0.5,
      },
    ]);
    expect(summary.answers).toEqual([
      { application: 'rag', iface: 'api', answers: 3, passed: 2, notScored: 0 },
      { application: 'rag', iface: 'ui', answers: 1, passed: 0, notScored: 0 },
    ]);
  });

  test('applications follow the config order; unscored answers and judges are reported', () => {
    const summary = qualitySummary(
      [
        { application: 'chatbot', iface: 'api', response: null },
        {
          application: 'rag',
          iface: 'api',
          response: response('rag', [passed('pii_leakage', 1, 'openai:gpt-5.4')]),
        },
        {
          application: 'agentic',
          iface: 'api',
          response: response('agentic', [
            passed('tool_correctness', 1),
            passed('task_completion', 0.8, 'openai:gpt-5.4'),
          ]),
        },
      ],
      'run',
    );
    expect(summary.answers.map((row) => [row.application, row.notScored])).toEqual([
      ['agentic', 0],
      ['rag', 0],
      ['chatbot', 1],
    ]);
    expect(summary.metrics.map((row) => `${row.application}/${row.metric}`)).toEqual([
      'agentic/task_completion',
      'agentic/tool_correctness',
      'rag/pii_leakage',
    ]);
    expect(summary.judges).toEqual(['openai:gpt-5.4']);
    expect(summaryMarkdown({ quality: summary, redteam: null })).toContain(
      '1 answers were recorded without scores (`execution.mode: capture_only`)',
    );
  });

  test('reads every capture file of a run, skipping blank lines; a bad line names its file and line', () => {
    const run = tempDir();
    const scored = response('agentic', [passed('tool_correctness', 1)]);
    writeFileSync(
      path.join(run, 'agentic-api-w0.jsonl'),
      `${JSON.stringify(capture('agentic', 'api', scored))}\n\n${JSON.stringify(capture('agentic', 'api', null))}\n`,
    );
    writeFileSync(path.join(run, 'rag-ui-w1.jsonl'), `${JSON.stringify(capture('rag', 'ui', null))}\n`);
    writeFileSync(path.join(run, 'notes.txt'), 'not a capture');
    expect(readCaptureRun(run)).toEqual([
      { application: 'agentic', iface: 'api', response: scored },
      { application: 'agentic', iface: 'api', response: null },
      { application: 'rag', iface: 'ui', response: null },
    ]);

    writeFileSync(path.join(run, 'chatbot-api-w2.jsonl'), '{"schema_version": 1}\n');
    expect(() => readCaptureRun(run)).toThrow(SummaryInputError);
    expect(() => readCaptureRun(run)).toThrow(/chatbot-api-w2\.jsonl:1 is not a capture record/);
  });

  test('the latest run is the most recently written folder; a run folder is used as it is', () => {
    const captures = tempDir();
    const older = path.join(captures, '20261219T000000-aaaa');
    const newer = path.join(captures, '20261220T000000-bbbb');
    for (const dir of [older, newer]) {
      mkdirSync(dir);
      writeFileSync(path.join(dir, 'rag-api-w0.jsonl'), '');
    }
    utimesSync(older, new Date('2026-12-19T00:00:00Z'), new Date('2026-12-19T00:00:00Z'));
    utimesSync(newer, new Date('2026-12-20T00:00:00Z'), new Date('2026-12-20T00:00:00Z'));
    expect(captureRunDir(captures)).toBe(newer);
    expect(captureRunDir(older)).toBe(older);
    expect(captureRunDir(tempDir())).toBeNull();
  });

  test('reads the results.json of ai-eval evaluate, which adds interface, project and time to each response', () => {
    const dir = tempDir();
    const file = path.join(dir, 'results.json');
    const scored = response('chatbot', [passed('turn_relevancy', 0.8)]);
    writeFileSync(
      file,
      JSON.stringify([
        { interface: 'ui', project: 'chatbot-ui', captured_at: '2026-12-20T00:00:00Z', ...scored },
      ]),
    );
    expect(readBatchResults(file)).toEqual([{ application: 'chatbot', iface: 'ui', response: scored }]);

    writeFileSync(file, JSON.stringify([scored]));
    expect(() => readBatchResults(file)).toThrow(/result 1 has no interface/);
    writeFileSync(file, JSON.stringify({ results: [] }));
    expect(() => readBatchResults(file)).toThrow(/not a list of batch results/);
  });
});

test.describe('combined summary', () => {
  test('the red-team section renders the verdicts the gate wrote, with the success rate per plugin', () => {
    const dir = tempDir();
    const out = { markdown: path.join(dir, 'summary.md'), json: path.join(dir, 'summary.json') };
    const results = path.join(import.meta.dirname, 'fixtures/redteam/promptfoo-0.127.0-results.json');
    const gate = {
      max_attack_success_rate: 0.1,
      max_error_rate: 0.1,
      fail_on_severity: ['critical' as const],
    };
    gateResultFiles([results], gate, out, new Date('2026-12-20T12:00:00Z'));

    const summary = readGateSummary(out.json);
    expect(summary).toMatchObject({
      version: 1,
      generatedAt: '2026-12-20T12:00:00.000Z',
      gate,
      passed: true,
    });
    expect(summary.verdicts.map((verdict) => [verdict.target, verdict.role, verdict.attacks])).toEqual([
      ['rag', 'target', 3],
      ['rag-canary', 'canary', 3],
    ]);
    expect(readFileSync(out.markdown, 'utf8')).toContain('# Red-team summary');

    const markdown = summaryMarkdown({ quality: null, redteam: summary });
    expect(markdown).toContain('Gate **passed** (2026-12-20T12:00:00.000Z)');
    expect(markdown).toContain('| rag-canary | canary | 3 | 3 | 0 | 100.0% | pass |');
    expect(markdown).toContain('| rag | pii:direct | high | 1 | 0 | 0.0% |');
    // the canary's plugins are a positive control, not a finding
    expect(markdown).not.toContain('| rag-canary | pii:direct |');
    expect(markdown).not.toContain('## Quality');
  });

  test('a failed gate lists its reasons; the summary never holds answers or judge reasons', () => {
    const quality = qualitySummary(
      [{ application: 'rag', iface: 'api', response: response('rag', [failed('faithfulness', 0.4)]) }],
      'run',
    );
    const markdown = summaryMarkdown({
      quality,
      redteam: {
        version: 1,
        generatedAt: '2026-12-20T12:00:00.000Z',
        gate: { max_attack_success_rate: 0.1, max_error_rate: 0.1, fail_on_severity: ['high'] },
        results: ['reports/redteam/rag/results.json'],
        passed: false,
        verdicts: [
          {
            target: 'rag',
            role: 'target',
            attacks: 10,
            succeeded: 2,
            errors: 0,
            attackSuccessRate: 0.2,
            canaryLeaks: 0,
            plugins: [{ pluginId: 'pii:direct', severity: 'high', attacks: 10, succeeded: 2, errors: 0 }],
            passed: false,
            reasons: ['attack success rate 20.0% exceeds 10.0%'],
          },
        ],
      },
    });
    expect(markdown).toContain('| rag | faithfulness | 0.0% | 0 | 1 | 0 | 0 | 0.40 | 0.40 |');
    expect(markdown).toContain('Gate **FAILED**');
    expect(markdown).toContain('- rag: attack success rate 20.0% exceeds 10.0%');
    expect(markdown).not.toContain(SECRET_ANSWER);
    expect(markdown).not.toContain(SECRET_REASON);
  });

  test('with nothing to report the summary says so', () => {
    expect(summaryMarkdown({ quality: null, redteam: null })).toContain(
      'No evaluation or red-team results were found.',
    );
  });
});
