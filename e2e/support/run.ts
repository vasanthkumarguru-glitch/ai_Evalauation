import { randomBytes } from 'node:crypto';

/** Identifies one Playwright run: names its capture folder and tags every request to the eval service. */
export const RUN_ID_ENV = 'EVAL_RUN_ID';

/** `20261216T063646-4b32`: sortable UTC time plus a random suffix (no long digit run that looks like PII). */
export function newRunId(now: Date = new Date()): string {
  const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, '');
  return `${stamp}-${randomBytes(2).toString('hex')}`;
}

/**
 * The run id: `$EVAL_RUN_ID` if set, else a new id stored there by the runner (playwright.config.ts
 * runs first in the runner process), so every worker process inherits the same value.
 */
export function currentRunId(): string {
  process.env[RUN_ID_ENV] ??= newRunId();
  return process.env[RUN_ID_ENV];
}
