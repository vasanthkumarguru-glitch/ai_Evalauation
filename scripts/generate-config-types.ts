/**
 * Generates `e2e/support/config.types.ts` from `config/schema/resolved-run.schema.json`, the contract
 * between `ai-eval resolve` (Python) and the Playwright code.
 *
 *   npm run config:types            write the file
 *   npm run config:types -- --check fail when it is out of date (CI)
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { compile, type JSONSchema } from 'json-schema-to-typescript';

import { REPO_ROOT, fromRepoRoot } from '../e2e/support/env';

const SCHEMA = fromRepoRoot('config/schema/resolved-run.schema.json');
const OUTPUT = fromRepoRoot('e2e/support/config.types.ts');
const BANNER = `/* eslint-disable */
/**
 * Generated from config/schema/resolved-run.schema.json by scripts/generate-config-types.ts.
 * Do not edit: change the Pydantic models, then run \`npm run config:schema && npm run config:types\`.
 */`;

type Node = Record<string, unknown>;

const isNode = (value: unknown): value is Node =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const ANNOTATIONS = new Set(['title', 'description', 'default', 'examples']);

/**
 * Makes Pydantic's schema friendlier to json-schema-to-typescript, which would otherwise
 *  * turn every property `title` ("Enabled", "Threshold", ...) into a named type alias, and
 *  * copy a `$ref` that has sibling annotations into a new numbered type (MetricToggleNoParams1, 2, ...).
 * Titles are kept on the root and on `$defs` entries (the models); `$ref` nodes keep only the `$ref`.
 */
function simplify(value: unknown, keepTitle = false): unknown {
  if (Array.isArray(value)) return value.map((item) => simplify(item));
  if (!isNode(value)) return value;
  if (
    typeof value.$ref === 'string' &&
    Object.keys(value).every((key) => key === '$ref' || ANNOTATIONS.has(key))
  ) {
    return { $ref: value.$ref };
  }
  const result: Node = {};
  for (const [key, child] of Object.entries(value)) {
    if (key === 'title' && !keepTitle) continue;
    if (key === '$defs' && isNode(child)) {
      result[key] = Object.fromEntries(
        Object.entries(child).map(([name, schema]) => [name, simplify(schema, true)]),
      );
    } else {
      result[key] = simplify(child);
    }
  }
  return result;
}

async function generate(): Promise<string> {
  const schema = JSON.parse(await readFile(SCHEMA, 'utf8')) as Node;
  const prepared = simplify(schema, true) as JSONSchema;
  return compile(prepared, 'ResolvedRun', {
    bannerComment: BANNER,
    additionalProperties: false,
    unreachableDefinitions: false,
    unknownAny: true,
    style: { singleQuote: true, printWidth: 110, trailingComma: 'all' },
  });
}

const check = process.argv.includes('--check');
const content = await generate();
const current = await readFile(OUTPUT, 'utf8').catch(() => '');
const relative = path.relative(REPO_ROOT, OUTPUT);

if (check) {
  if (current !== content) {
    console.error(`✗ ${relative} is out of date. Run \`npm run config:types\` and commit the result.`);
    process.exitCode = 1;
  } else {
    console.log(`checked ${relative}`);
  }
} else if (current === content) {
  console.log(`${relative} is up to date`);
} else {
  await writeFile(OUTPUT, content, 'utf8');
  console.log(`wrote ${relative}`);
}
