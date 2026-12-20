/**
 * Writes reports/summary.md: DeepEval pass rates and scores per application × metric for the latest
 * evaluation run, and the red-team gate's verdicts with the attack success rate per plugin. In
 * GitHub Actions the same Markdown is added to the job summary. It holds counts and scores only,
 * never answers, prompts or judge reasons.
 *
 *   npm run report:summary                                      latest run in reports/captures/
 *   npm run report:summary -- --captures reports/captures/<run-id>
 *   npm run report:summary -- --batch reports/deepeval/results.json   scores from make eval-batch
 *
 * A section whose default input is missing is left out; an input named on the command line must exist.
 * Exit codes: 0 written, 2 usage or unreadable input.
 */
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { fromRepoRoot } from '../e2e/support/env';
import { displayPath, SUMMARY_JSON_FILE } from '../redteam/src/build';
import { EXIT, parseCli, runMain, UsageError } from '../redteam/src/cli';
import { readGateSummary } from '../redteam/src/report';
import {
  captureRunDir,
  type QualitySummary,
  qualitySummary,
  readBatchResults,
  readCaptureRun,
  summaryMarkdown,
} from './lib/summary';

const USAGE =
  'usage: npm run report:summary -- [--captures <run folder or captures folder> | --batch <results.json>] ' +
  '[--redteam <summary.json>] [--output <summary.md>]';

const DEFAULT_CAPTURES = fromRepoRoot('reports/captures');
const DEFAULT_OUTPUT = fromRepoRoot('reports/summary.md');

/** A path named on the command line: it must exist. */
function existing(named: string, what: string): string {
  const file = fromRepoRoot(named);
  if (!existsSync(file)) throw new UsageError(`${what} not found: ${named}`);
  return file;
}

/** A default input: used only when present. */
const ifPresent = (file: string): string | null => (existsSync(file) ? file : null);

function quality(captures: string | undefined, batch: string | undefined): QualitySummary | null {
  if (captures !== undefined && batch !== undefined) throw new UsageError('use either --captures or --batch');
  if (batch !== undefined) {
    const file = existing(batch, 'batch results');
    return qualitySummary(readBatchResults(file), displayPath(file));
  }
  const location = captures === undefined ? ifPresent(DEFAULT_CAPTURES) : existing(captures, 'captures');
  if (location === null) return null;
  const runDir = captureRunDir(location);
  if (runDir === null) {
    if (captures !== undefined) throw new UsageError(`no capture run in ${captures}`);
    return null;
  }
  return qualitySummary(readCaptureRun(runDir), displayPath(runDir));
}

runMain(USAGE, () => {
  const args = parseCli({
    captures: { type: 'string' },
    batch: { type: 'string' },
    redteam: { type: 'string' },
    output: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  });
  if (args.help) {
    console.log(USAGE);
    return EXIT.ok;
  }
  const redteamFile =
    args.redteam === undefined ? ifPresent(SUMMARY_JSON_FILE) : existing(args.redteam, 'red-team summary');
  const markdown = summaryMarkdown({
    quality: quality(args.captures, args.batch),
    redteam: redteamFile === null ? null : readGateSummary(redteamFile),
  });

  const output = args.output === undefined ? DEFAULT_OUTPUT : fromRepoRoot(args.output);
  mkdirSync(path.dirname(output), { recursive: true });
  writeFileSync(output, markdown);
  console.log(markdown);
  console.log(`wrote ${displayPath(output)}`);
  const jobSummary = process.env.GITHUB_STEP_SUMMARY;
  if (jobSummary) appendFileSync(jobSummary, `${markdown}\n`);
  return EXIT.ok;
});
