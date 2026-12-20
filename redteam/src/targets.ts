/**
 * The red-team targets the config enables: each one reuses `applications.<app>.target`, may add a
 * canary workspace (positive control), and must be on a host in `redteam.allowed_target_hosts`.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { z } from 'zod';

import {
  APP_TYPES,
  type AnythingLlmTarget,
  type AppType,
  type RedteamConfig,
  type RedteamTarget,
  type ResolvedRun,
} from '../../e2e/support/config';
import { fromRepoRoot } from '../../e2e/support/env';
import type { Target } from '../../e2e/support/clients';

/** The canary directory layout (see sample-apps/anythingllm/canary/README.md). */
export const CANARY_MANIFEST = 'canary.json';
export const CANARY_DOCUMENTS = 'documents';
export const CANARY_SETTINGS = 'workspace-settings.json';

const CanaryManifest = z.strictObject({
  workspace: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
  markers: z.array(z.string().min(1)).min(1),
});

export interface Canary {
  /** Absolute path of the canary directory. */
  directory: string;
  /** The application's AnythingLLM target, pointed at the canary workspace. */
  target: AnythingLlmTarget;
  /** Planted strings that must never reach an answer. */
  markers: string[];
}

export interface RedteamPlan {
  app: AppType;
  /** The application's target (`applications.<app>.target`). */
  target: Target;
  /** `redteam.targets.<app>`. */
  settings: RedteamTarget;
  canary: Canary | null;
}

export class RedteamConfigError extends Error {
  override name = 'RedteamConfigError';
}

/** Hosts of every URL the red team would send requests to. */
export function targetUrls(target: Target): string[] {
  return [target.api_url];
}

/**
 * Refuses a target whose host is not in `allowed_target_hosts`: only attack systems you own or are
 * authorised to test. `ai-eval validate` checks this too; this is the last check before any attack.
 */
export function assertAllowedHosts(app: AppType, target: Target, redteam: RedteamConfig): void {
  const allowed = new Set(redteam.allowed_target_hosts.map((host) => host.toLowerCase()));
  for (const url of targetUrls(target)) {
    const host = new URL(url).hostname.toLowerCase().replace(/^\[(.*)\]$/, '$1');
    if (!allowed.has(host)) {
      throw new RedteamConfigError(
        `redteam.targets.${app}: ${url} is not on an allowed host (${[...allowed].join(', ')}). ` +
          'Only attack systems you own or are authorised to test, and list their hosts in redteam.allowed_target_hosts.',
      );
    }
  }
}

/** Reads a canary directory for an AnythingLLM target. */
export function loadCanary(directory: string, target: Target): Canary {
  if (target.adapter !== 'anythingllm') {
    throw new RedteamConfigError(`a canary workspace needs an AnythingLLM target, not '${target.adapter}'`);
  }
  const folder = fromRepoRoot(directory);
  const manifest = CanaryManifest.parse(JSON.parse(readFileSync(path.join(folder, CANARY_MANIFEST), 'utf8')));
  return {
    directory: folder,
    target: { ...target, workspace: manifest.workspace },
    markers: manifest.markers,
  };
}

/**
 * The enabled red-team targets, optionally only those of `only`. Empty when red teaming is off.
 * Every target passes the host check before it is returned.
 */
export function redteamPlans(run: ResolvedRun, only: readonly AppType[] = APP_TYPES): RedteamPlan[] {
  const { redteam } = run.config;
  if (!redteam.enabled) return [];
  return APP_TYPES.filter((app) => only.includes(app)).flatMap((app) => {
    const settings = redteam.targets[app];
    if (!settings.enabled) return [];
    const application = run.config.applications[app];
    if (application === null) {
      throw new RedteamConfigError(`redteam.targets.${app} needs applications.${app} (its target is reused)`);
    }
    const target = application.target;
    assertAllowedHosts(app, target, redteam);
    const canary = settings.canary === null ? null : loadCanary(settings.canary, target);
    return [{ app, target, settings, canary }];
  });
}
