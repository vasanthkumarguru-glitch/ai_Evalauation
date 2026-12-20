/** Runs the repository's pinned promptfoo (node_modules/promptfoo) as a child process. */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { fromRepoRoot, REPO_ROOT } from '../../e2e/support/env';

/** promptfoo's exit code when the evaluation finished and some tests failed (attacks succeeded). */
export const PROMPTFOO_TESTS_FAILED = 100;

/** promptfoo's command-line entry point, run with this Node so it works the same on every OS. */
export function promptfooEntryPoint(): string {
  const packageDir = fromRepoRoot('node_modules/promptfoo');
  const manifest = JSON.parse(readFileSync(path.join(packageDir, 'package.json'), 'utf8')) as {
    bin?: Record<string, string>;
  };
  const bin = manifest.bin?.promptfoo;
  if (!bin) throw new Error('node_modules/promptfoo has no `promptfoo` executable; run npm ci');
  return path.join(packageDir, bin);
}

/** Runs `promptfoo <args>` with inherited output and resolves with its exit code. */
export function runPromptfoo(args: readonly string[], env: NodeJS.ProcessEnv): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [promptfooEntryPoint(), ...args], {
      cwd: REPO_ROOT,
      env,
      stdio: 'inherit',
    });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      resolve(code ?? (signal ? 1 : 0));
    });
  });
}
