/**
 * The eval config as seen by Playwright.
 *
 * Python (`ai-eval resolve`) is the single implementation of config loading: YAML 1.1 booleans,
 * `${VAR:-default}` interpolation, validation, defaults, dataset parsing and the run plan. This module
 * runs it once in the Playwright runner process, caches the JSON in a temp file and hands the path to
 * workers through `EVAL_RESOLVED_CONFIG`, so every process sees exactly the same config. The JSON is
 * checked against `config/schema/resolved-run.schema.json` with Ajv and typed by the generated
 * `config.types.ts`, so a drift between the Python models and the TypeScript code fails loudly.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { Ajv2020 } from 'ajv/dist/2020.js';

import type { ApplicationPlan, ResolvedRun } from './config.types';
import { REPO_ROOT, fromRepoRoot, loadDotEnv } from './env';

export type * from './config.types';

export type AppType = 'agentic' | 'rag' | 'chatbot';
export const APP_TYPES: readonly AppType[] = ['agentic', 'rag', 'chatbot'];

/** How Playwright reaches an application: its API, or its web UI in a browser. */
export type Interface = 'api' | 'ui';
export const INTERFACES: readonly Interface[] = ['api', 'ui'];

/** Path of the resolved JSON. Set by the runner; set it yourself to replay a run resolved elsewhere. */
export const RESOLVED_CONFIG_ENV = 'EVAL_RESOLVED_CONFIG';
const RESOLVED_BY_ENV = 'EVAL_RESOLVED_CONFIG_BY';
const SCHEMA_PATH = fromRepoRoot('config/schema/resolved-run.schema.json');

export class EvalConfigError extends Error {
  override name = 'EvalConfigError';
}

/** Runs `ai-eval resolve` (for `configPath`, default $EVAL_CONFIG) and returns the JSON file it wrote. */
function runResolve(configPath?: string): string {
  const output = path.join(mkdtempSync(path.join(os.tmpdir(), 'ai-eval-')), 'resolved-run.json');
  const args = ['run', '--quiet', '--directory', 'eval-engine', 'ai-eval', 'resolve'];
  if (configPath !== undefined) args.push(fromRepoRoot(configPath));
  args.push('--output', output);
  try {
    execFileSync('uv', args, { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  } catch (error) {
    const { stderr, message } = error as { stderr?: string; message: string };
    const details = stderr?.trim() ? stderr.trim() : message;
    throw new EvalConfigError(`The eval config is invalid or could not be resolved:\n${details}`);
  }
  return output;
}

function validate(data: unknown, source: string): ResolvedRun {
  const ajv = new Ajv2020({ allErrors: true, strict: true });
  const schema = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8')) as Record<string, unknown>;
  const isResolvedRun = ajv.compile<ResolvedRun>(schema);
  if (!isResolvedRun(data)) {
    const details = ajv.errorsText(isResolvedRun.errors, { separator: '\n  ', dataVar: 'resolved' });
    throw new EvalConfigError(
      `${source} does not match ${path.relative(REPO_ROOT, SCHEMA_PATH)}:\n  ${details}\n` +
        'Regenerate the contract with `npm run config:schema && npm run config:types`.',
    );
  }
  return data;
}

/** Resolves one config file without caching or touching the environment (unit tests, tools). */
export function resolveRun(configPath: string): ResolvedRun {
  const file = runResolve(configPath);
  return validate(JSON.parse(readFileSync(file, 'utf8')), file);
}

let cached: ResolvedRun | undefined;

/**
 * Returns the resolved run: the validated config, the run plan and the datasets of enabled
 * applications. Throws `EvalConfigError` (listing every problem) when the config is invalid.
 */
export function loadEvalConfig(): ResolvedRun {
  if (cached) return cached;
  loadDotEnv();
  let file = process.env[RESOLVED_CONFIG_ENV];
  if (file) {
    const isRunner = process.env.TEST_WORKER_INDEX === undefined;
    if (isRunner && process.env[RESOLVED_BY_ENV] !== 'runner') {
      console.warn(
        `[ai-eval] using the pre-resolved config ${file} (unset ${RESOLVED_CONFIG_ENV} to re-read YAML)`,
      );
    }
  } else {
    file = runResolve();
    process.env[RESOLVED_CONFIG_ENV] = file; // inherited by Playwright's worker processes
    process.env[RESOLVED_BY_ENV] = 'runner';
  }
  cached = validate(JSON.parse(readFileSync(file, 'utf8')), file);
  return cached;
}

/** The enabled applications (level-1 flags) with their plans, in a stable order. */
export function enabledApplications(run: ResolvedRun): { app: AppType; plan: ApplicationPlan }[] {
  return APP_TYPES.flatMap((app) => {
    const plan = run.plan[app];
    return plan ? [{ app, plan }] : [];
  });
}
