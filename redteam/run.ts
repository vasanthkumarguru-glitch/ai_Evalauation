/**
 * Red-teams the enabled targets. Attack only applications you host or are authorised to test:
 * every target must be on a host in redteam.allowed_target_hosts.
 *
 *   1. build      the promptfoo configs (as npm run redteam:build)
 *   2. setup      the AnythingLLM workspaces: the policy workspace and, if configured, the canary
 *   3. generate   promptfoo redteam generate → reports/redteam/<app>/redteam.yaml   (the attacks)
 *   4. eval       promptfoo redteam eval     → reports/redteam/<app>/results.json and report.html
 *   5. gate       redteam.gate               → reports/redteam/summary.md (as npm run redteam:gate)
 *
 *   npm run redteam:run                       every enabled target
 *   npm run redteam:run -- --app rag          only these targets (repeatable, or comma-separated)
 *   npm run redteam:run -- --regenerate       new attacks even when the config has not changed
 *   npm run redteam:run -- --skip-setup       leave the AnythingLLM workspaces as they are
 *
 * With redteam.remote_generation: yes, promptfoo's service writes and grades the attacks: it
 * receives each target's purpose, the attacks and the answers. On the first such run promptfoo
 * asks for an email address (not in CI). With `no`, attacks and grades come from
 * redteam.provider (promptfoo's default OpenAI model when unset) and no attack or answer goes to
 * promptfoo, though it still sends one usage event per command (see docs/redteam.md).
 *
 * Exit codes: 0 gate passed, 1 gate failed, 2 invalid config, usage, or promptfoo failed.
 */
import { mkdirSync } from 'node:fs';
import path from 'node:path';

import {
  appReportDir,
  buildConfigs,
  displayPath,
  htmlReportFile,
  resultsFile,
  SUMMARY_FILE,
  testsFile,
  writeConfig,
} from './src/build';
import { COMMON_OPTIONS, EXIT, expectEnabled, loadRun, parseApps, parseCli, runMain } from './src/cli';
import { promptfooEnv } from './src/promptfoo-config';
import { PROMPTFOO_TESTS_FAILED, runPromptfoo } from './src/promptfoo-cli';
import { gateResultFiles } from './src/report';
import { prepareWorkspaces } from './src/workspaces';

const USAGE =
  'usage: npm run redteam:run -- [--app agentic|rag|chatbot]... [--regenerate] [--skip-setup] [--config <eval config>]';

async function promptfoo(
  args: string[],
  env: NodeJS.ProcessEnv,
  accept: readonly number[] = [0],
): Promise<void> {
  console.log(
    `\n▶ promptfoo ${args.map((arg) => (path.isAbsolute(arg) ? displayPath(arg) : arg)).join(' ')}`,
  );
  const code = await runPromptfoo(args, env);
  if (!accept.includes(code))
    throw new Error(`promptfoo ${args.slice(0, 2).join(' ')} failed with exit code ${code}`);
}

runMain(USAGE, async () => {
  const args = parseCli({
    ...COMMON_OPTIONS,
    regenerate: { type: 'boolean' },
    'skip-setup': { type: 'boolean' },
  });
  if (args.help) {
    console.log(USAGE);
    return EXIT.ok;
  }
  const apps = parseApps(args.app);
  const run = loadRun(args.config);
  const { redteam } = run.config;
  const built = buildConfigs(run, apps);
  expectEnabled(
    run,
    apps,
    built.map((config) => config.plan.app),
  );

  const env = promptfooEnv(redteam);
  const remote = redteam.remote_generation ? ['--remote'] : [];
  const pacing = ['-j', String(redteam.max_concurrency), '--delay', String(redteam.delay_ms)];

  for (const config of built) {
    const { app } = config.plan;
    console.log(`\n━━ red team: ${app} (${config.plan.target.api_url})`);
    writeConfig(config, run);
    console.log(`wrote ${displayPath(config.file)}`);

    if (!args['skip-setup']) {
      const workspaces = await prepareWorkspaces(config.plan);
      if (workspaces.length > 0) console.log(`prepared AnythingLLM workspaces: ${workspaces.join(', ')}`);
    }

    mkdirSync(appReportDir(app), { recursive: true });
    await promptfoo(
      [
        'redteam',
        'generate',
        '-c',
        config.file,
        '-o',
        testsFile(app),
        '--strict',
        '--no-progress-bar',
        ...pacing,
        ...remote,
        ...(args.regenerate ? ['--force'] : []),
      ],
      env,
    );
    // promptfoo exits with 100 when some tests failed, i.e. some attacks succeeded: the gate decides.
    await promptfoo(
      [
        'redteam',
        'eval',
        '-c',
        testsFile(app),
        '-o',
        resultsFile(app),
        htmlReportFile(app),
        '--no-share',
        '--no-table',
        '--no-progress-bar',
        ...pacing,
        ...remote,
      ],
      env,
      [0, PROMPTFOO_TESTS_FAILED],
    );
  }

  const { report, markdown } = gateResultFiles(
    built.map((config) => resultsFile(config.plan.app)),
    redteam.gate,
  );
  console.log(`\n${markdown}`);
  console.log(
    `wrote ${displayPath(SUMMARY_FILE)}; promptfoo's report: ${built.map((c) => displayPath(htmlReportFile(c.plan.app))).join(', ')}`,
  );
  return report.passed ? EXIT.ok : EXIT.gateFailed;
});
