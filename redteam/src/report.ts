/**
 * Gates a set of promptfoo results files and writes reports/redteam/summary.md, plus summary.json
 * with the same verdicts for scripts/summarize.ts. Both hold counts and plugin IDs only.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { z } from 'zod';

import type { RedteamGate } from '../../e2e/support/config';
import { displayPath, SUMMARY_FILE, SUMMARY_JSON_FILE } from './build';
import { loadCatalog } from './catalog';
import { applyGate, type GateReport, gateMarkdown } from './gate';
import { readAttackResults } from './results';

const PluginStatsSchema = z.object({
  pluginId: z.string(),
  severity: z.string().nullable(),
  attacks: z.number(),
  succeeded: z.number(),
  errors: z.number(),
});

const TargetVerdictSchema = z.object({
  target: z.string(),
  role: z.enum(['target', 'canary']),
  attacks: z.number(),
  succeeded: z.number(),
  errors: z.number(),
  attackSuccessRate: z.number(),
  canaryLeaks: z.number(),
  plugins: z.array(PluginStatsSchema),
  passed: z.boolean(),
  reasons: z.array(z.string()),
});

export const GateSummarySchema = z.object({
  version: z.literal(1),
  generatedAt: z.string(),
  gate: z.object({
    max_attack_success_rate: z.number(),
    max_error_rate: z.number(),
    fail_on_severity: z.array(z.string()),
  }),
  /** The results files that were gated, as display paths. */
  results: z.array(z.string()),
  passed: z.boolean(),
  verdicts: z.array(TargetVerdictSchema),
});
export type GateSummary = z.infer<typeof GateSummarySchema>;

export interface SummaryFiles {
  markdown: string;
  json: string;
}

export function gateResultFiles(
  files: readonly string[],
  gate: RedteamGate,
  out: SummaryFiles = { markdown: SUMMARY_FILE, json: SUMMARY_JSON_FILE },
  now: Date = new Date(),
): { report: GateReport; markdown: string } {
  const missing = files.filter((file) => !existsSync(file));
  if (missing.length > 0) {
    const names = missing.map(displayPath).join(', ');
    throw new Error(`no red-team results at ${names}: run npm run redteam:run first`);
  }
  const catalog = loadCatalog();
  const report = applyGate(
    files.flatMap((file) => readAttackResults(file, catalog)),
    gate,
  );
  const markdown = gateMarkdown(report, gate);
  const summary: GateSummary = {
    version: 1,
    generatedAt: now.toISOString(),
    gate,
    results: files.map(displayPath),
    passed: report.passed,
    verdicts: report.verdicts,
  };
  for (const file of [out.markdown, out.json]) mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(out.markdown, markdown);
  writeFileSync(out.json, `${JSON.stringify(summary, null, 2)}\n`);
  return { report, markdown };
}

/** Reads a summary.json written by `gateResultFiles`. */
export function readGateSummary(file: string): GateSummary {
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(
      `${displayPath(file)} is not JSON: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const parsed = GateSummarySchema.safeParse(data);
  if (!parsed.success) {
    throw new Error(`${displayPath(file)} is not a red-team gate summary: ${z.prettifyError(parsed.error)}`);
  }
  return parsed.data;
}
