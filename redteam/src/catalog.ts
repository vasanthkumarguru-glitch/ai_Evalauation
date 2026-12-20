/** The promptfoo IDs and default severities in redteam/catalog/promptfoo.json (npm run redteam:catalog). */
import { readFileSync } from 'node:fs';

import { z } from 'zod';

import { fromRepoRoot } from '../../e2e/support/env';

export const CATALOG_FILE = fromRepoRoot('redteam/catalog/promptfoo.json');

const Catalog = z.object({
  promptfoo: z.string(),
  severities: z.array(z.string()),
  plugins: z.record(
    z.string(),
    z.object({
      severity: z.string().nullable(),
      remote_only: z.boolean(),
      default: z.boolean(),
      description: z.string().nullable(),
    }),
  ),
  plugin_collections: z.record(z.string(), z.object({ remote_only: z.boolean() })),
  frameworks: z.array(z.string()),
  strategies: z.record(
    z.string(),
    z.object({ remote_only: z.boolean(), default: z.boolean(), multi_turn: z.boolean() }),
  ),
  strategy_collections: z.array(z.string()),
});
export type Catalog = z.infer<typeof Catalog>;

export function loadCatalog(file: string = CATALOG_FILE): Catalog {
  return Catalog.parse(JSON.parse(readFileSync(file, 'utf8')));
}

/** promptfoo's default severity of a plugin, or null when the catalog has none. */
export function pluginSeverity(catalog: Catalog, pluginId: string): string | null {
  return catalog.plugins[pluginId]?.severity ?? null;
}

/** Whether a strategy runs a multi-turn conversation (it then relies on the target's own session). */
export function isMultiTurn(catalog: Catalog, strategyId: string): boolean {
  return catalog.strategies[strategyId]?.multi_turn ?? false;
}
