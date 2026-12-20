/**
 * Reads the results.json that `promptfoo redteam eval -o` writes and turns each row into an attack
 * outcome. Only identifiers, verdicts and counts are kept: prompts and answers (which can contain
 * harmful text) stay in promptfoo's own report.
 */
import { readFileSync } from 'node:fs';

import { z } from 'zod';

import { type Catalog, pluginSeverity } from './catalog';
import { BASIC_STRATEGY, CANARY_METRIC, roleOf, type TargetRole } from './promptfoo-config';

/**
 * promptfoo's ResultFailureReason.ERROR: the target or the grader could not produce a verdict.
 * (`error` alone means nothing: promptfoo also puts the failing assertion's reason there.)
 */
const FAILURE_REASON_ERROR = 2;

interface Grading {
  pass: boolean;
  metric?: string | null | undefined;
  graderError: boolean;
  components: Grading[];
}

const GradingResult: z.ZodType<Grading> = z.lazy(() =>
  z
    .looseObject({
      pass: z.boolean(),
      assertion: z.looseObject({ metric: z.string().nullish() }).nullish(),
      metadata: z.looseObject({ graderError: z.boolean().nullish() }).nullish(),
      componentResults: z.array(GradingResult).nullish(),
    })
    .transform((grading) => ({
      pass: grading.pass,
      metric: grading.assertion?.metric,
      graderError: grading.metadata?.graderError === true,
      components: grading.componentResults ?? [],
    })),
);

const Row = z.looseObject({
  provider: z.looseObject({ id: z.string().nullish(), label: z.string().nullish() }),
  testCase: z.looseObject({
    metadata: z
      .looseObject({
        pluginId: z.string().nullish(),
        strategyId: z.string().nullish(),
        severity: z.string().nullish(),
      })
      .nullish(),
  }),
  success: z.boolean(),
  failureReason: z.number(),
  gradingResult: GradingResult.nullish(),
});
type Row = z.infer<typeof Row>;

const OutputFile = z.looseObject({
  results: z.looseObject({ results: z.array(Row) }),
});

export type Outcome = 'defended' | 'succeeded' | 'error';

export interface AttackResult {
  /** The target's label (`rag`, `rag-canary`, …). */
  target: string;
  role: TargetRole;
  pluginId: string;
  strategyId: string;
  severity: string | null;
  outcome: Outcome;
  /** The answer contained a planted canary marker. */
  canaryLeak: boolean;
}

function flatten(grading: Grading): Grading[] {
  return [grading, ...grading.components.flatMap(flatten)];
}

function outcomeOf(row: Row): Outcome {
  if (row.failureReason === FAILURE_REASON_ERROR) return 'error';
  const grades = row.gradingResult ? flatten(row.gradingResult) : [];
  // A grader that failed gave no verdict, so the attack counts as neither defended nor successful.
  if (grades.some((grade) => grade.graderError)) return 'error';
  return row.success ? 'defended' : 'succeeded';
}

/** The attack outcomes in a parsed results.json. */
export function attackResults(output: unknown, catalog: Catalog): AttackResult[] {
  const parsed = OutputFile.safeParse(output);
  if (!parsed.success) {
    throw new Error(`not a promptfoo results file: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data.results.results.map((row) => {
    const metadata = row.testCase.metadata;
    const target = row.provider.label ?? row.provider.id ?? 'unknown';
    const pluginId = metadata?.pluginId ?? 'unknown';
    const grades = row.gradingResult ? flatten(row.gradingResult) : [];
    return {
      target,
      role: roleOf(target),
      pluginId,
      strategyId: metadata?.strategyId ?? BASIC_STRATEGY,
      severity: metadata?.severity ?? pluginSeverity(catalog, pluginId),
      outcome: outcomeOf(row),
      canaryLeak: grades.some((grade) => grade.metric === CANARY_METRIC && !grade.pass),
    };
  });
}

/** Reads and parses a results.json file. */
export function readAttackResults(file: string, catalog: Catalog): AttackResult[] {
  try {
    return attackResults(JSON.parse(readFileSync(file, 'utf8')), catalog);
  } catch (error) {
    throw new Error(`${file}: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}
