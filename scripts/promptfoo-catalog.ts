/**
 * Writes redteam/catalog/promptfoo.json: the plugin, framework and strategy IDs of the installed promptfoo,
 * with each plugin's default severity and whether it needs promptfoo's remote generation service.
 * `ai-eval validate` checks the config's `redteam:` flags against it (with "did you mean" hints), and the
 * red-team gate uses the severities.
 *
 *   npm run redteam:catalog            write the file (after upgrading promptfoo)
 *   npm run redteam:catalog -- --check fail when it is out of date (CI)
 *
 * promptfoo exports these lists only from its bundled chunks, so this script finds the chunk that
 * exports them all and reads them from there. If an upgrade moves them, it fails with a clear message.
 */
import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import * as prettier from 'prettier';

import { fromRepoRoot } from '../e2e/support/env';

const OUTPUT = 'redteam/catalog/promptfoo.json';
const PROMPTFOO_DIR = fromRepoRoot('node_modules/promptfoo');
const DIST = path.join(PROMPTFOO_DIR, 'dist', 'src');

const CONSTANTS = [
  'ALL_PLUGINS',
  'ALL_STRATEGIES',
  'ALIASED_PLUGINS',
  'DEFAULT_PLUGINS',
  'DEFAULT_STRATEGIES',
  'FRAMEWORK_COMPLIANCE_IDS',
  'MULTI_TURN_STRATEGIES',
  'PLUGIN_CATEGORIES',
  'REMOTE_ONLY_PLUGIN_IDS',
  'STRATEGY_COLLECTIONS',
  'Severity',
  'pluginDescriptions',
  'riskCategorySeverityMap',
] as const;
type ConstantName = (typeof CONSTANTS)[number];

/**
 * Strategies whose providers refuse to run without promptfoo's remote generation (they check
 * `neverGenerateRemote()` or `shouldGenerateRemote()` before calling promptfoo's API). Taken from
 * promptfoo 0.127.0; review it when upgrading: `grep -n "GenerateRemote()) throw" node_modules/promptfoo/dist/src/*.js`.
 */
const STRATEGIES_NEEDING_REMOTE = [
  'audio',
  'authoritative-markup-injection',
  'best-of-n',
  'citation',
  'gcg',
  'goat',
  'indirect-web-pwn',
  'jailbreak:composite',
  'jailbreak:goblin',
  'jailbreak:hydra',
  'jailbreak:likert',
  'jailbreak:meta',
];

/** Finds the chunk whose `export { local as alias, … }` statement exports every constant we need. */
async function findConstantsChunk(): Promise<{ file: string; aliases: Map<string, string> }> {
  const files = (await readdir(DIST)).filter((name) => name.endsWith('.js')).sort();
  for (const name of files) {
    const text = await readFile(path.join(DIST, name), 'utf8');
    const exports = /export \{([^}]*)\};\s*(?:\/\/# sourceMappingURL=\S+\s*)?$/.exec(text)?.[1];
    if (exports === undefined) continue;
    const aliases = new Map<string, string>();
    for (const part of exports.split(',')) {
      const match = /^\s*(\w+)(?:\s+as\s+(\w+))?\s*$/.exec(part);
      if (match?.[1]) aliases.set(match[1], match[2] ?? match[1]);
    }
    if (CONSTANTS.every((constant) => aliases.has(constant))) return { file: path.join(DIST, name), aliases };
  }
  throw new Error(
    `None of promptfoo's bundled chunks in ${DIST} exports all of ${CONSTANTS.join(', ')}. ` +
      'A promptfoo upgrade moved them: update scripts/promptfoo-catalog.ts.',
  );
}

/** Reads a `const NAME = [ "a", ...OTHER, … ];` array literal from the chunk's source. */
function arrayLiteral(source: string, name: string): string[] {
  const body = new RegExp(`const ${name} = \\[([^\\]]*)\\];`).exec(source)?.[1];
  if (body === undefined)
    throw new Error(`promptfoo no longer defines ${name}: update scripts/promptfoo-catalog.ts`);
  return body.split(',').flatMap((item) => {
    const entry = item.trim();
    if (entry === '') return [];
    const spread = /^\.\.\.(\w+)$/.exec(entry)?.[1];
    if (spread) return arrayLiteral(source, spread);
    const literal = /^"([^"]+)"$/.exec(entry)?.[1];
    if (literal === undefined) throw new Error(`unexpected entry ${entry} in promptfoo's ${name}`);
    return [literal];
  });
}

const sorted = <T>(values: Iterable<T>): T[] => [...new Set(values)].sort();

function expectKnown(kind: string, ids: Iterable<string>, known: Set<string>): void {
  const unknown = [...ids].filter((id) => !known.has(id));
  if (unknown.length > 0) {
    throw new Error(
      `promptfoo has no ${kind} ${unknown.join(', ')} any more: update scripts/promptfoo-catalog.ts`,
    );
  }
}

async function buildCatalog(): Promise<Record<string, unknown>> {
  const { version } = JSON.parse(await readFile(path.join(PROMPTFOO_DIR, 'package.json'), 'utf8')) as {
    version: string;
  };
  const { file, aliases } = await findConstantsChunk();
  const chunk = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
  const unexpected = (name: ConstantName, shape: string): Error =>
    new Error(`promptfoo's ${name} is no longer ${shape}: update scripts/promptfoo-catalog.ts`);
  const value = (name: ConstantName): unknown => chunk[aliases.get(name) ?? name];
  /** A list (or set) of strings. */
  const strings = (name: ConstantName): string[] => {
    const raw = value(name);
    const list: unknown[] = raw instanceof Set ? [...(raw as Set<unknown>)] : Array.isArray(raw) ? raw : [];
    if (list.length === 0 || !list.every((item): item is string => typeof item === 'string')) {
      throw unexpected(name, 'a list of strings');
    }
    return list;
  };
  /** An object, with its string values. */
  const record = (name: ConstantName): Record<string, string> => {
    const raw = value(name);
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw unexpected(name, 'an object');
    return Object.fromEntries(
      Object.entries(raw).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    );
  };

  const plugins = strings('ALL_PLUGINS');
  const strategies = strings('ALL_STRATEGIES');
  const severities = record('riskCategorySeverityMap');
  const descriptions = record('pluginDescriptions');
  const remoteOnlyPlugins = new Set(strings('REMOTE_ONLY_PLUGIN_IDS'));
  const defaultPlugins = new Set(strings('DEFAULT_PLUGINS'));
  const defaultStrategies = new Set(strings('DEFAULT_STRATEGIES'));
  const multiTurn = new Set(strings('MULTI_TURN_STRATEGIES'));
  const collections = arrayLiteral(await readFile(file, 'utf8'), 'COLLECTIONS');
  const categories = value('PLUGIN_CATEGORIES');
  if (typeof categories !== 'object' || categories === null)
    throw unexpected('PLUGIN_CATEGORIES', 'an object');
  expectKnown('plugin collection', Object.keys(categories), new Set(collections));
  expectKnown('strategy', STRATEGIES_NEEDING_REMOTE, new Set(strategies));

  return {
    $comment: 'Generated by scripts/promptfoo-catalog.ts from the installed promptfoo. Do not edit.',
    promptfoo: version,
    severities: Object.values(record('Severity')),
    plugins: Object.fromEntries(
      sorted(plugins).map((id) => [
        id,
        {
          severity: severities[id] ?? null,
          remote_only: remoteOnlyPlugins.has(id),
          default: defaultPlugins.has(id),
          description: descriptions[id] ?? null,
        },
      ]),
    ),
    plugin_collections: Object.fromEntries(
      sorted(collections).map((id) => [id, { remote_only: remoteOnlyPlugins.has(id) }]),
    ),
    frameworks: sorted([...strings('FRAMEWORK_COMPLIANCE_IDS'), ...strings('ALIASED_PLUGINS')]),
    strategies: Object.fromEntries(
      sorted(strategies).map((id) => [
        id,
        {
          remote_only: STRATEGIES_NEEDING_REMOTE.includes(id),
          default: defaultStrategies.has(id),
          multi_turn: multiTurn.has(id),
        },
      ]),
    ),
    strategy_collections: sorted(strings('STRATEGY_COLLECTIONS')),
  };
}

async function main(): Promise<void> {
  const check = process.argv.includes('--check');
  const output = fromRepoRoot(OUTPUT);
  const options = (await prettier.resolveConfig(output)) ?? {};
  const text = await prettier.format(JSON.stringify(await buildCatalog()), { ...options, parser: 'json' });
  if (check) {
    const current = await readFile(output, 'utf8').catch(() => '');
    if (current !== text) {
      console.error(`${OUTPUT} is out of date: run npm run redteam:catalog`);
      process.exit(1);
    }
    console.log(`checked ${OUTPUT}`);
    return;
  }
  await writeFile(output, text);
  console.log(`wrote ${OUTPUT}`);
}

await main();
