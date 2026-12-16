import { existsSync } from 'node:fs';
import path from 'node:path';

/** Absolute path of the repository root (this file lives in `e2e/support/`). */
export const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');

/** Resolves a repo-relative path (as written in config files) to an absolute path. */
export function fromRepoRoot(relativePath: string): string {
  return path.isAbsolute(relativePath) ? relativePath : path.join(REPO_ROOT, relativePath);
}

let dotEnvLoaded = false;

/**
 * Loads `<repo>/.env` into `process.env` once, using Node's built-in loader (no dotenv dependency).
 * Variables that are already set win, so CI secrets are never overridden by a stray local file.
 */
export function loadDotEnv(file: string = path.join(REPO_ROOT, '.env')): void {
  if (dotEnvLoaded) return;
  dotEnvLoaded = true;
  if (existsSync(file)) process.loadEnvFile(file);
}

/** Returns a required environment variable or fails with an actionable message. */
export function requireEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === '') {
    throw new Error(
      `Environment variable ${name} is not set. Add it to .env (see .env.example) or to your CI secrets.`,
    );
  }
  return value;
}

/** True when running under a CI provider (GitHub Actions sets CI=true). */
export const isCI = Boolean(process.env.CI);
