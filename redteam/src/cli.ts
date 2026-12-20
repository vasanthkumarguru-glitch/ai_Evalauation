/** Shared plumbing of the red-team command-line scripts (redteam/*.ts). */
import { parseArgs, type ParseArgsOptionsConfig } from 'node:util';

import {
  APP_TYPES,
  type AppType,
  loadEvalConfig,
  resolveRun,
  type ResolvedRun,
} from '../../e2e/support/config';
import { loadDotEnv } from '../../e2e/support/env';

/** Exit codes of every red-team script. */
export const EXIT = { ok: 0, gateFailed: 1, usage: 2 } as const;

export class UsageError extends Error {
  override name = 'UsageError';
}

const isAppType = (value: string): value is AppType => (APP_TYPES as readonly string[]).includes(value);

/** `--app rag --app chatbot` or `--app rag,chatbot`; undefined when no --app was given. */
export function parseApps(values: readonly string[] | undefined): AppType[] | undefined {
  if (!values || values.length === 0) return undefined;
  return values
    .flatMap((value) => value.split(','))
    .map((value) => value.trim())
    .map((value) => {
      if (!isAppType(value)) throw new UsageError(`--app ${value}: expected one of ${APP_TYPES.join(', ')}`);
      return value;
    });
}

/** Options every script accepts: `--app` (repeatable) and `--config` (default $EVAL_CONFIG). */
export const COMMON_OPTIONS = {
  app: { type: 'string', multiple: true },
  config: { type: 'string' },
  help: { type: 'boolean', short: 'h' },
} as const satisfies ParseArgsOptionsConfig;

/** Parses the command line strictly; an unknown option is a usage error. */
export function parseCli<const O extends ParseArgsOptionsConfig>(
  options: O,
  argv: string[] = process.argv.slice(2),
) {
  try {
    return parseArgs({ args: argv, options, strict: true, allowPositionals: false }).values;
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
}

/** The resolved eval config: `--config <file>`, else $EVAL_CONFIG, else config/eval.config.yaml. */
export function loadRun(configPath: string | undefined): ResolvedRun {
  loadDotEnv();
  return configPath === undefined ? loadEvalConfig() : resolveRun(configPath);
}

/** Fails when `--app` names a target that the config does not enable. */
export function expectEnabled(
  run: ResolvedRun,
  apps: readonly AppType[] | undefined,
  found: readonly AppType[],
): void {
  const { redteam } = run.config;
  if (!redteam.enabled) {
    throw new Error(
      `red teaming is off (redteam.enabled in ${run.config_path}): switch it on there, or for one run ` +
        'with REDTEAM_ENABLED=yes if the config reads it (the shipped config does)',
    );
  }
  const missing = (apps ?? []).filter((app) => !found.includes(app));
  if (missing.length > 0) {
    throw new UsageError(
      `not enabled in ${run.config_path}: ${missing.map((app) => `redteam.targets.${app}`).join(', ')}`,
    );
  }
  if (found.length === 0) throw new UsageError(`no red-team target is enabled in ${run.config_path}`);
}

/** Runs a script's main function and exits with its code; errors exit with EXIT.usage. */
export function runMain(usage: string, main: () => Promise<number> | number): void {
  Promise.resolve()
    .then(main)
    .then(
      (code) => {
        process.exitCode = code;
      },
      (error: unknown) => {
        const message = error instanceof Error ? error.message : String(error);
        console.error(`error: ${message}`);
        if (error instanceof UsageError) console.error(`\n${usage}`);
        process.exitCode = EXIT.usage;
      },
    );
}
