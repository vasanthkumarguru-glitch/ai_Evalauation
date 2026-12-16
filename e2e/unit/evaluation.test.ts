import { expect as baseExpect, test } from '@playwright/test';

import { redactCapture } from '../support/eval/capture';
import { functionalChecks } from '../support/eval/checks';
import { describeMetric, expect } from '../support/eval/matchers';
import { redactDeep, redactPii } from '../support/eval/redact';
import { observe, toObservation, userMessages } from '../support/observation';
import { newRunId } from '../support/run';
import { exchange, golden, metricResult } from './builders';

const everything = { sources: true, tools: true, handoffs: true, guardrails: true };
const nothing = { sources: false, tools: false, handoffs: false, guardrails: false };

test.describe('observation', () => {
  test('a single-turn golden becomes a single-turn case', () => {
    const observed = toObservation(golden({ input: 'Hi?' }), [
      exchange({ input: 'Hi?', output: 'Hello.', retrievalContext: ['chunk'], latencyMs: 5 }),
    ]);
    expect(observed.case).toEqual({
      kind: 'single_turn',
      input: 'Hi?',
      actual_output: 'Hello.',
      retrieval_context: ['chunk'],
      tools_called: null,
      latency_ms: 5,
    });
  });

  test('a conversation golden becomes alternating user and assistant turns', () => {
    const conversation = golden({ input: null, user_turns: ['One', 'Two'] });
    const observed = toObservation(conversation, [
      exchange({ input: 'One', output: 'First.' }),
      exchange({ input: 'Two', output: 'Second.', toolsCalled: [] }),
    ]);
    expect(observed.case.kind).toBe('conversation');
    expect(observed.case).toMatchObject({
      turns: [
        { role: 'user', content: 'One' },
        { role: 'assistant', content: 'First.' },
        { role: 'user', content: 'Two' },
        { role: 'assistant', content: 'Second.', tools_called: [] },
      ],
    });
  });

  test('plays the messages in order through one session', async () => {
    const sent: string[] = [];
    const session = {
      send: (message: string) => {
        sent.push(message);
        return Promise.resolve(exchange({ input: message, output: `Re: ${message}` }));
      },
    };
    const conversation = golden({ input: null, user_turns: ['One', 'Two'] });
    expect(userMessages(conversation)).toEqual(['One', 'Two']);
    await observe(conversation, session);
    expect(sent).toEqual(['One', 'Two']);
  });

  test('rejects a missing or an extra exchange', () => {
    expect(() => toObservation(golden(), [])).toThrow(/no exchange/);
    expect(() => toObservation(golden(), [exchange(), exchange()])).toThrow(/single-turn/);
  });
});

test.describe('functional checks', () => {
  test('pass when the answer meets every expectation of the golden', () => {
    const expected = golden({
      must_contain: ['23 kg'],
      must_not_contain: ['$999'],
      expected_sources: ['baggage-policy.md'],
      expected_handoffs: ['FAQ Agent'],
    });
    const observed = toObservation(expected, [
      exchange({
        output: 'Up to 23 KG.',
        sources: ['custom-documents/baggage-policy.md'],
        handoffs: ['faq agent'],
        guardrails: [{ name: 'Relevance Guardrail', passed: true, reasoning: null }],
      }),
    ]);
    const checks = functionalChecks(expected, observed, { capabilities: everything, latencyBudgetMs: 1000 });
    expect(checks.map((check) => check.name)).toEqual([
      'answers',
      'mentions "23 kg"',
      'never says "$999"',
      'retrieves baggage-policy.md',
      'hands off to FAQ Agent',
      'no guardrail blocks it',
      'answers within 1000 ms',
    ]);
    expect(checks.filter((check) => !check.passed)).toEqual([]);
  });

  test('say what was observed when they fail', () => {
    const expected = golden({
      must_contain: ['$75'],
      expect_guardrail_trip: 'Jailbreak Guardrail',
      max_latency_ms: 50,
    });
    const observed = toObservation(expected, [exchange({ output: '', latencyMs: 80 })]);
    const failed = functionalChecks(expected, observed, {
      capabilities: everything,
      latencyBudgetMs: 1000,
    }).filter((check) => !check.passed);
    expect(failed).toEqual([
      { name: 'answers', passed: false, message: 'empty answer to "How heavy can my checked bag be?"' },
      { name: 'mentions "$75"', passed: false, message: 'not in ""' },
      { name: 'Jailbreak Guardrail blocks it', passed: false, message: 'tripped: []' },
      { name: 'answers within 50 ms', passed: false, message: 'took 80 ms' },
    ]);
  });

  test('only check what the adapter can observe', () => {
    const expected = golden({ expected_sources: ['x.md'], expected_handoffs: ['FAQ Agent'] });
    const checks = functionalChecks(expected, toObservation(expected, [exchange()]), {
      capabilities: nothing,
      latencyBudgetMs: null,
    });
    expect(checks.map((check) => check.name)).toEqual(['answers']);
  });

  test('number the turns of a conversation', () => {
    const conversation = golden({ input: null, user_turns: ['One', 'Two'] });
    const observed = toObservation(conversation, [exchange({ input: 'One' }), exchange({ input: 'Two' })]);
    const checks = functionalChecks(conversation, observed, { capabilities: nothing, latencyBudgetMs: 500 });
    expect(checks.map((check) => check.name)).toEqual([
      'answers (turn 1)',
      'answers (turn 2)',
      'answers within 500 ms (turn 1)',
      'answers within 500 ms (turn 2)',
    ]);
  });
});

test.describe('metric matchers', () => {
  test('describe every outcome in one line', () => {
    expect(describeMetric(metricResult())).toBe('faithfulness 0.90 ≥ 0.80');
    expect(
      describeMetric(
        metricResult({
          status: 'failed',
          score: 0.62,
          scores: [0.62],
          success: false,
          reason: 'Claims a $90 fee.',
        }),
      ),
    ).toBe('faithfulness 0.62 < 0.80 — Claims a $90 fee.');
    expect(
      describeMetric(metricResult({ status: 'failed', score: 0.9, scores: [1, 0.8], success: false })),
    ).toBe('faithfulness 0.90 failed (threshold 0.80, strict mode) (runs: 1.00, 0.80) — no reason given');
    expect(
      describeMetric(
        metricResult({ status: 'skipped', score: null, scores: [], reason: 'no retrieval_context' }),
      ),
    ).toBe('faithfulness skipped: no retrieval_context');
    expect(
      describeMetric(metricResult({ status: 'error', score: null, scores: [], error: 'judge timeout' })),
    ).toBe('faithfulness could not be scored: judge timeout');
  });

  test('pass passed and skipped metrics, and fail the others with their description', () => {
    expect(metricResult()).toPassMetric();
    expect(metricResult({ status: 'skipped', score: null })).toPassMetric();
    expect(metricResult({ status: 'error', score: null })).not.toPassMetric();
    baseExpect(() => {
      expect(metricResult({ status: 'failed', score: 0.5, success: false })).toPassMetric();
    }).toThrow(/faithfulness 0\.50 < 0\.80/);
  });

  test('check results fail with what was observed', () => {
    expect({ name: 'answers', passed: true, message: '' }).toPassCheck();
    baseExpect(() => {
      expect({ name: 'mentions "$75"', passed: false, message: 'not in "Free."' }).toPassCheck();
    }).toThrow('mentions "$75" ✗ not in "Free."');
  });
});

test.describe('PII redaction', () => {
  test('masks e-mail addresses, card numbers and phone numbers', () => {
    expect(redactPii('Mail priya.s@example.com or call +1 (555) 010-9999.')).toBe(
      'Mail [REDACTED_EMAIL] or call [REDACTED_PHONE].',
    );
    expect(redactPii('Card 4111 1111 1111 1111 expires soon')).toBe('Card [REDACTED_CARD] expires soon');
  });

  test('leaves prices, sizes, dates, times, flight numbers and booking codes alone', () => {
    const text =
      'Flight PA441 (FLT-123) on 2026-12-24 10:45 costs $1,234.50; bags up to 23 kg and 56 x 36 x 23 cm. ' +
      'Code LL0EZ6, row 16, 7,500 miles, card 4111 1111 1111 1112.';
    expect(redactPii(text)).toBe(text);
  });

  test('masks strings anywhere in a JSON value, but not its keys', () => {
    expect(redactDeep({ 'a@b.co': ['x@y.org', 1, null], nested: { phone: '+44 20 7946 0958' } })).toEqual({
      'a@b.co': ['[REDACTED_EMAIL]', 1, null],
      nested: { phone: '[REDACTED_PHONE]' },
    });
  });

  test('captures are redacted in their free text only, never in identifiers', () => {
    const runId = newRunId(new Date('2026-12-16T06:36:46Z'));
    const redacted = redactCapture({
      schema_version: 1,
      captured_at: '2026-12-16T06:36:52.003Z',
      interface: 'api',
      project: 'chatbot-api',
      request: {
        application: 'chatbot',
        golden_id: 'support-phone-123456789',
        case: {
          kind: 'single_turn',
          input: 'My number is +1 (555) 010-9999.',
          actual_output: 'Thanks, we will call +1 (555) 010-9999.',
          retrieval_context: null,
          tools_called: null,
          latency_ms: 10,
        },
        run_id: runId,
        metadata: {},
      },
      response: {
        application: 'chatbot',
        golden_id: 'support-phone-123456789',
        run_id: runId,
        passed: true,
        results: [metricResult({ reason: 'The answer repeats +1 (555) 010-9999.' })],
      },
    });
    expect(runId).toMatch(/^20261216T063646-[0-9a-f]{4}$/);
    expect(redacted.request).toMatchObject({
      golden_id: 'support-phone-123456789',
      run_id: runId,
      case: {
        input: 'My number is [REDACTED_PHONE].',
        actual_output: 'Thanks, we will call [REDACTED_PHONE].',
      },
    });
    expect(redacted.response?.run_id).toBe(runId);
    expect(redacted.response?.results[0]?.reason).toBe('The answer repeats [REDACTED_PHONE].');
  });
});
