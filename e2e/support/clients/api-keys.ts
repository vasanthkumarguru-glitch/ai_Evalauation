/**
 * API keys for the applications under test.
 *
 * A key comes from its environment variable (`target.api_key_env`, e.g. from .env or CI secrets).
 * For a fresh local AnythingLLM, the setup project can generate one and store it here instead, in
 * `playwright/.auth/` (gitignored, readable only by you), so `npm test` works without manual steps.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { fromRepoRoot } from '../env';

export const KEY_FILE = fromRepoRoot('playwright/.auth/api-keys.json');

function readStore(): Record<string, string> {
  if (!existsSync(KEY_FILE)) return {};
  return JSON.parse(readFileSync(KEY_FILE, 'utf8')) as Record<string, string>;
}

/** The key the setup project stored for an application's base URL, if any. */
export function storedApiKey(baseUrl: string): string | undefined {
  return readStore()[baseUrl];
}

export function storeApiKey(baseUrl: string, key: string): void {
  mkdirSync(path.dirname(KEY_FILE), { recursive: true });
  writeFileSync(KEY_FILE, `${JSON.stringify({ ...readStore(), [baseUrl]: key }, null, 2)}\n`, {
    mode: 0o600,
  });
  chmodSync(KEY_FILE, 0o600);
}

/** `$envName`, else a key stored by the setup project for `baseUrl`. */
export function apiKey(envName: string, baseUrl: string): string | undefined {
  const fromEnv = process.env[envName];
  if (fromEnv) return fromEnv; // an empty variable counts as unset
  return storedApiKey(baseUrl);
}
