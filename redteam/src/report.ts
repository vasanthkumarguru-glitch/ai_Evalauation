/** Gates a set of promptfoo results files and writes reports/redteam/summary.md. */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { RedteamGate } from '../../e2e/support/config';
import { displayPath, SUMMARY_FILE } from './build';
import { loadCatalog } from './catalog';
import { applyGate, type GateReport, gateMarkdown } from './gate';
import { readAttackResults } from './results';

export function gateResultFiles(
  files: readonly string[],
  gate: RedteamGate,
  summaryFile: string = SUMMARY_FILE,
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
  mkdirSync(path.dirname(summaryFile), { recursive: true });
  writeFileSync(summaryFile, markdown);
  return { report, markdown };
}
