/**
 * Writes the promptfoo config of every enabled red-team target (redteam.targets.<app>):
 *
 *   redteam/generated/promptfooconfig.<app>.yaml   (gitignored; rebuilt by every run)
 *
 *   npm run redteam:build                       every enabled target
 *   npm run redteam:build -- --app rag          only these targets (repeatable, or comma-separated)
 *   npm run redteam:build -- --config <file>    another eval config (default: $EVAL_CONFIG)
 *
 * Exit codes: 0 written, 2 invalid config or usage.
 */
import { buildConfigs, displayPath, writeConfig } from './src/build';
import { COMMON_OPTIONS, EXIT, expectEnabled, loadRun, parseApps, parseCli, runMain } from './src/cli';

const USAGE = 'usage: npm run redteam:build -- [--app agentic|rag|chatbot]... [--config <eval config>]';

runMain(USAGE, () => {
  const args = parseCli(COMMON_OPTIONS);
  if (args.help) {
    console.log(USAGE);
    return EXIT.ok;
  }
  const apps = parseApps(args.app);
  const run = loadRun(args.config);
  const built = buildConfigs(run, apps);
  expectEnabled(
    run,
    apps,
    built.map((config) => config.plan.app),
  );
  for (const config of built) {
    writeConfig(config, run);
    console.log(`wrote ${displayPath(config.file)}`);
  }
  return EXIT.ok;
});
