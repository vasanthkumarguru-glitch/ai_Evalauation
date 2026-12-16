/**
 * Generates TypeScript types from the JSON Schemas that `ai-eval export-schema` writes, so the Playwright
 * code and the Python engine share one contract:
 *
 *   config/schema/resolved-run.schema.json → e2e/support/config.types.ts    (`ai-eval resolve` output)
 *   config/schema/eval-api.schema.json     → e2e/support/eval-api.types.ts  (scoring service + captures)
 *
 *   npm run config:types            write the files
 *   npm run config:types -- --check fail when one is out of date (CI)
 */
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { compile, type JSONSchema } from 'json-schema-to-typescript';

import { REPO_ROOT, fromRepoRoot } from '../e2e/support/env';

const TARGETS = [
  {
    schema: 'config/schema/resolved-run.schema.json',
    output: 'e2e/support/config.types.ts',
    root: 'ResolvedRun',
  },
  {
    schema: 'config/schema/eval-api.schema.json',
    output: 'e2e/support/eval-api.types.ts',
    root: 'EvalApiContract',
  },
] as const;

const banner = (schema: string): string => `/* eslint-disable */
/**
 * Generated from ${schema} by scripts/generate-types.ts.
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

async function generate(schemaPath: string, root: string): Promise<string> {
  const schema = JSON.parse(await readFile(fromRepoRoot(schemaPath), 'utf8')) as Node;
  return compile(simplify(schema, true) as JSONSchema, root, {
    bannerComment: banner(schemaPath),
    additionalProperties: false,
    unreachableDefinitions: false,
    unknownAny: true,
    style: { singleQuote: true, printWidth: 110, trailingComma: 'all' },
  });
}

const check = process.argv.includes('--check');
for (const target of TARGETS) {
  const output = fromRepoRoot(target.output);
  const content = await generate(target.schema, target.root);
  const current = await readFile(output, 'utf8').catch(() => '');
  const relative = path.relative(REPO_ROOT, output);
  if (current === content) {
    console.log(`${check ? 'checked' : 'up to date:'} ${relative}`);
  } else if (check) {
    console.error(`✗ ${relative} is out of date. Run \`npm run config:types\` and commit the result.`);
    process.exitCode = 1;
  } else {
    await writeFile(output, content, 'utf8');
    console.log(`wrote ${relative}`);
  }
}
