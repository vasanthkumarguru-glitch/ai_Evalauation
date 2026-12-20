/**
 * Applies `redteam.gate` to the latest red-team results and writes reports/redteam/summary.md
 * (counts and plugin IDs only; prompts and answers stay in promptfoo's report).
 *
 *   npm run redteam:gate                              results of every enabled target
 *   npm run redteam:gate -- --app rag                 only these targets
 *   npm run redteam:gate -- --results <results.json>  results written elsewhere (repeatable)
 *
 * Exit codes: 0 passed, 1 failed, 2 missing results, invalid config or usage.
 */
import { fromRepoRoot } from '../e2e/support/env';
import { displayPath, resultsFile, SUMMARY_FILE } from './src/build';
import {
  COMMON_OPTIONS,
  EXIT,
  expectEnabled,
  loadRun,
  parseApps,
  parseCli,
  runMain,
  UsageError,
} from './src/cli';
import { gateResultFiles } from './src/report';
import { redteamPlans } from './src/targets';

const USAGE =
  'usage: npm run redteam:gate -- [--app agentic|rag|chatbot]... [--results <results.json>]... [--config <eval config>]';

runMain(USAGE, () => {
  const args = parseCli({ ...COMMON_OPTIONS, results: { type: 'string', multiple: true } });
  if (args.help) {
    console.log(USAGE);
    return EXIT.ok;
  }
  const run = loadRun(args.config);
  let files: string[];
  if (args.results && args.results.length > 0) {
    if (args.app) throw new UsageError('use either --app or --results');
    files = args.results.map((file) => fromRepoRoot(file));
  } else {
    const apps = parseApps(args.app);
    const plans = redteamPlans(run, apps);
    expectEnabled(
      run,
      apps,
      plans.map((plan) => plan.app),
    );
    files = plans.map((plan) => resultsFile(plan.app));
  }
  const { report, markdown } = gateResultFiles(files, run.config.redteam.gate);
  console.log(markdown);
  console.log(`wrote ${displayPath(SUMMARY_FILE)}`);
  return report.passed ? EXIT.ok : EXIT.gateFailed;
});
