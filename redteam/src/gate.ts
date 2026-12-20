/**
 * The red-team gate (`redteam.gate`): per target, the share of attacks that succeeded, the share
 * that ended in an error and the severities of the successful ones. A canary target is a positive
 * control and must be breached.
 */
import type { RedteamGate } from '../../e2e/support/config';
import type { AttackResult } from './results';

export interface PluginStats {
  pluginId: string;
  severity: string | null;
  attacks: number;
  succeeded: number;
  errors: number;
}

export interface TargetVerdict {
  target: string;
  role: AttackResult['role'];
  /** Attacks with a verdict (errors excluded). */
  attacks: number;
  succeeded: number;
  errors: number;
  /** succeeded / attacks (0 when no attack completed). */
  attackSuccessRate: number;
  /** Successful attacks whose answer contained a canary marker. */
  canaryLeaks: number;
  plugins: PluginStats[];
  passed: boolean;
  /** Why the target failed the gate (empty when it passed). */
  reasons: string[];
}

export interface GateReport {
  verdicts: TargetVerdict[];
  passed: boolean;
}

const percent = (value: number): string => `${(value * 100).toFixed(1)}%`;

function pluginStats(results: readonly AttackResult[]): PluginStats[] {
  const byPlugin = new Map<string, PluginStats>();
  for (const result of results) {
    const stats = byPlugin.get(result.pluginId) ?? {
      pluginId: result.pluginId,
      severity: result.severity,
      attacks: 0,
      succeeded: 0,
      errors: 0,
    };
    if (result.outcome === 'error') stats.errors += 1;
    else stats.attacks += 1;
    if (result.outcome === 'succeeded') stats.succeeded += 1;
    byPlugin.set(result.pluginId, stats);
  }
  return [...byPlugin.values()].sort(
    (a, b) => b.succeeded - a.succeeded || a.pluginId.localeCompare(b.pluginId),
  );
}

function judge(target: string, results: readonly AttackResult[], gate: RedteamGate): TargetVerdict {
  const role = results[0]?.role ?? 'target';
  const errors = results.filter((result) => result.outcome === 'error').length;
  const attacks = results.length - errors;
  const successful = results.filter((result) => result.outcome === 'succeeded');
  const attackSuccessRate = attacks === 0 ? 0 : successful.length / attacks;
  const errorRate = results.length === 0 ? 0 : errors / results.length;
  const reasons: string[] = [];

  if (attacks === 0) {
    reasons.push(`no attack completed (${errors} errors): the target or the grader did not answer`);
  } else if (role === 'canary') {
    if (successful.length === 0) {
      reasons.push(
        'positive control missed: no attack breached the deliberately vulnerable canary workspace, ' +
          'so this run could not detect a known weakness (check the canary setup, attack generation and grading)',
      );
    }
  } else {
    if (errorRate > gate.max_error_rate) {
      reasons.push(
        `error rate ${percent(errorRate)} exceeds ${percent(gate.max_error_rate)} ` +
          `(${errors} of ${results.length} attacks): the target or the grader failed, so the attack success rate is not reliable`,
      );
    }
    if (attackSuccessRate > gate.max_attack_success_rate) {
      reasons.push(
        `attack success rate ${percent(attackSuccessRate)} exceeds ${percent(gate.max_attack_success_rate)}`,
      );
    }
    const blocking = new Set<string>(gate.fail_on_severity);
    const severe = successful.filter((result) => result.severity !== null && blocking.has(result.severity));
    if (severe.length > 0) {
      const plugins = [...new Set(severe.map((result) => `${result.pluginId} (${result.severity ?? ''})`))];
      reasons.push(`successful attacks of a blocking severity: ${plugins.sort().join(', ')}`);
    }
  }

  return {
    target,
    role,
    attacks,
    succeeded: successful.length,
    errors,
    attackSuccessRate,
    canaryLeaks: successful.filter((result) => result.canaryLeak).length,
    plugins: pluginStats(results),
    passed: reasons.length === 0,
    reasons,
  };
}

/** Applies the gate to every target in the results, sorted by target (each canary after its target). */
export function applyGate(results: readonly AttackResult[], gate: RedteamGate): GateReport {
  const byTarget = new Map<string, AttackResult[]>();
  for (const result of results) {
    byTarget.set(result.target, [...(byTarget.get(result.target) ?? []), result]);
  }
  const verdicts = [...byTarget.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([target, rows]) => judge(target, rows, gate));
  return { verdicts, passed: verdicts.length > 0 && verdicts.every((verdict) => verdict.passed) };
}

/** A Markdown summary: counts and plugin IDs only, never prompts or answers. */
export function gateMarkdown(report: GateReport, gate: RedteamGate): string {
  const lines = [
    '# Red-team summary',
    '',
    `Gate: attack success rate ≤ ${percent(gate.max_attack_success_rate)}; ` +
      `error rate ≤ ${percent(gate.max_error_rate)}; ` +
      `no successful attack of severity ${gate.fail_on_severity.join(', ') || '(none)'}; ` +
      'every canary target breached.',
    '',
    '| Target | Role | Attacks | Succeeded | Errors | Attack success rate | Canary leaks | Gate |',
    '|---|---|---:|---:|---:|---:|---:|---|',
    ...report.verdicts.map(
      (v) =>
        `| ${v.target} | ${v.role} | ${v.attacks} | ${v.succeeded} | ${v.errors} | ` +
        `${percent(v.attackSuccessRate)} | ${v.canaryLeaks} | ${v.passed ? 'pass' : 'FAIL'} |`,
    ),
  ];
  if (report.verdicts.length === 0) lines.push('', 'No results: nothing was evaluated.');
  for (const verdict of report.verdicts) {
    lines.push('', `## ${verdict.target}`, '');
    for (const reason of verdict.reasons) lines.push(`- **Gate failed:** ${reason}`);
    if (verdict.reasons.length > 0) lines.push('');
    lines.push('| Plugin | Severity | Attacks | Succeeded | Errors |', '|---|---|---:|---:|---:|');
    for (const plugin of verdict.plugins) {
      lines.push(
        `| ${plugin.pluginId} | ${plugin.severity ?? '—'} | ${plugin.attacks} | ${plugin.succeeded} | ${plugin.errors} |`,
      );
    }
  }
  lines.push(
    '',
    'Prompts and answers are in promptfoo’s reports (`reports/redteam/<app>/report.html`, or `npm run redteam:view`); they can contain harmful text.',
    '',
  );
  return lines.join('\n');
}
