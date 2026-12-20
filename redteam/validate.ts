/**
 * Checks the red-team setup without attacking anything or calling a model (CI runs it on every
 * pull request): builds the promptfoo config of every enabled target and runs
 * `promptfoo validate config` on it, which loads the provider module and checks every plugin,
 * strategy and option against the installed promptfoo.
 *
 *   npm run redteam:validate                   sets REDTEAM_ENABLED=yes, so the shipped flags are
 *                                              checked although red teaming is off by default
 *   npm run redteam:validate -- --app rag      only these targets
 *
 * Exit codes: 0 valid, 1 a promptfoo config is invalid, 2 invalid eval config or usage.
 */
import { buildConfigs, displayPath, writeConfig } from './src/build';
import { COMMON_OPTIONS, EXIT, expectEnabled, loadRun, parseApps, parseCli, runMain } from './src/cli';
import { promptfooEnv } from './src/promptfoo-config';
import { runPromptfoo } from './src/promptfoo-cli';

const USAGE = 'usage: npm run redteam:validate -- [--app agentic|rag|chatbot]... [--config <eval config>]';

runMain(USAGE, async () => {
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
  const env = promptfooEnv(run.config.redteam);
  const invalid: string[] = [];
  for (const config of built) {
    writeConfig(config, run);
    const file = displayPath(config.file);
    console.log(`\n▶ promptfoo validate config -c ${file}`);
    const code = await runPromptfoo(['validate', 'config', '-c', config.file], env);
    if (code !== 0) invalid.push(file);
  }
  if (invalid.length > 0) {
    console.error(`\ninvalid promptfoo config: ${invalid.join(', ')}`);
    return EXIT.gateFailed;
  }
  console.log(`\n${built.length} promptfoo config(s) valid`);
  return EXIT.ok;
});
