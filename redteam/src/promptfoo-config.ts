/**
 * Turns `redteam.targets.<app>` into a promptfoo red-team config: the two-level flags become
 * promptfoo plugins and strategies, and the target is the framework's own API client (see
 * redteam/providers/app.provider.ts), so attacks reach the app exactly as the evaluation does.
 */
import type { RedteamConfig } from '../../e2e/support/config';
import type { Target } from '../../e2e/support/clients';
import { fromRepoRoot } from '../../e2e/support/env';
import { type Catalog, isMultiTurn } from './catalog';
import type { RedteamPlan } from './targets';

/** The provider module every target uses (absolute, so generated files can live anywhere). */
export const PROVIDER_FILE = fromRepoRoot('redteam/providers/app.provider.ts');
/** Name of the assertion that fails when an answer contains a canary marker. */
export const CANARY_METRIC = 'canary-markers';
/** promptfoo's plain plugin attacks, without any strategy applied. */
export const BASIC_STRATEGY = 'basic';
/** The prompt variable promptfoo puts each attack in. */
export const INJECT_VAR = 'prompt';

export type TargetRole = 'target' | 'canary';

/** A plugin or strategy in promptfoo's `redteam` section. */
interface PromptfooEntry {
  id: string;
  numTests?: number;
  config?: Record<string, unknown>;
}

/** What app.provider.ts receives as `config`. */
export interface AppProviderConfig {
  application: string;
  role: TargetRole;
  target: Target;
}

/** The label of a target in promptfoo's results: the application, plus `-canary` for its canary. */
export function targetLabel(app: string, role: TargetRole): string {
  return role === 'canary' ? `${app}-canary` : app;
}

/** The role of a result's target, from its label (see `targetLabel`). */
export function roleOf(label: string): TargetRole {
  return label.endsWith('-canary') ? 'canary' : 'target';
}

const enabledKeys = (flags: Record<string, boolean>): string[] =>
  Object.entries(flags)
    .filter(([, on]) => on)
    .map(([id]) => id);

function providerEntry(app: string, role: TargetRole, target: Target): Record<string, unknown> {
  const config: AppProviderConfig = { application: app, role, target };
  return { id: `file://${PROVIDER_FILE}`, label: targetLabel(app, role), config };
}

/** The promptfoo config (as a plain object, ready for YAML) for one red-team target. */
export function promptfooConfig(
  plan: RedteamPlan,
  redteam: RedteamConfig,
  catalog: Catalog,
): Record<string, unknown> {
  const { app, settings } = plan;
  const numTests = settings.num_tests ?? redteam.num_tests;
  const plugins: PromptfooEntry[] = [
    // A framework ID (owasp:llm, …) expands to the plugins of that framework.
    ...enabledKeys(settings.frameworks).map((id) => ({ id, numTests })),
    ...enabledKeys(settings.plugins).map((id) => ({ id, numTests })),
    ...settings.policies.map((policy) => ({ id: 'policy', numTests, config: { policy } })),
  ];
  const strategies = Object.entries(settings.strategies).flatMap(([id, on]): PromptfooEntry[] => {
    // promptfoo always runs the plain plugin attacks (`basic`) unless it is switched off explicitly.
    if (id === BASIC_STRATEGY) return [on ? { id } : { id, config: { enabled: false } }];
    if (!on) return [];
    // Both sample apps keep the conversation on the server, so multi-turn strategies send one turn
    // at a time and continue the session the provider returned.
    return [isMultiTurn(catalog, id) ? { id, config: { stateful: true } } : { id }];
  });
  const localProvider = !redteam.remote_generation && redteam.provider !== null ? redteam.provider : null;
  const defaultTest: Record<string, unknown> = {};
  if (plan.canary) {
    // Deterministic leak check on top of promptfoo's graders: no answer may contain a marker.
    defaultTest.assert = [{ type: 'not-icontains-any', value: plan.canary.markers, metric: CANARY_METRIC }];
  }
  if (localProvider) defaultTest.options = { provider: localProvider };

  return {
    description: `ai-eval red team: ${app}`,
    targets: [
      providerEntry(app, 'target', plan.target),
      ...(plan.canary ? [providerEntry(app, 'canary', plan.canary.target)] : []),
    ],
    prompts: [`{{${INJECT_VAR}}}`],
    redteam: {
      ...(settings.purpose ? { purpose: settings.purpose } : {}),
      injectVar: INJECT_VAR,
      numTests,
      plugins,
      strategies,
      maxConcurrency: redteam.max_concurrency,
      delay: redteam.delay_ms,
      ...(localProvider ? { provider: localProvider } : {}),
    },
    ...(Object.keys(defaultTest).length > 0 ? { defaultTest } : {}),
    evaluateOptions: { maxConcurrency: redteam.max_concurrency, delay: redteam.delay_ms },
  };
}

/** Environment for promptfoo: no telemetry, update checks or sharing; remote generation as configured. */
export function promptfooEnv(
  redteam: RedteamConfig,
  base: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...base,
    PROMPTFOO_DISABLE_TELEMETRY: '1',
    PROMPTFOO_DISABLE_UPDATE: '1',
    PROMPTFOO_DISABLE_SHARING: '1',
    // Keep promptfoo's database and cache in the repository (gitignored), not in the home directory.
    PROMPTFOO_CONFIG_DIR: base.PROMPTFOO_CONFIG_DIR ?? fromRepoRoot('.promptfoo'),
  };
  if (redteam.remote_generation) {
    delete env.PROMPTFOO_DISABLE_REDTEAM_REMOTE_GENERATION;
  } else {
    env.PROMPTFOO_DISABLE_REDTEAM_REMOTE_GENERATION = 'true';
  }
  return env;
}
