/**
 * The small path language of the `http_json` adapter's response mappings:
 *
 *   answer                       a property
 *   choices[0].message.content   an array element, then properties
 *   sources[*].text              `[*]` maps over an array, so the result is an array
 */

type Token = { kind: 'key'; key: string } | { kind: 'index'; index: number } | { kind: 'all' };

const TOKEN = /([^.[\]]+)|\[(\d+|\*)\]|\./y;

export class JsonPathError extends Error {
  override name = 'JsonPathError';
}

/** Splits a path into tokens; throws `JsonPathError` for a malformed path. */
export function parsePath(path: string): Token[] {
  const tokens: Token[] = [];
  TOKEN.lastIndex = 0;
  let expectSegment = true;
  while (TOKEN.lastIndex < path.length) {
    const start = TOKEN.lastIndex;
    const match = TOKEN.exec(path);
    if (!match) throw new JsonPathError(`invalid path '${path}' at position ${start}`);
    const [text, key, bracket] = match;
    if (text === '.') {
      if (expectSegment) throw new JsonPathError(`invalid path '${path}': empty segment at ${start}`);
      expectSegment = true;
    } else if (key !== undefined) {
      if (!expectSegment) throw new JsonPathError(`invalid path '${path}': missing '.' before '${key}'`);
      tokens.push({ kind: 'key', key });
      expectSegment = false;
    } else if (bracket !== undefined) {
      tokens.push(bracket === '*' ? { kind: 'all' } : { kind: 'index', index: Number(bracket) });
      expectSegment = false;
    }
  }
  if (tokens.length === 0 || expectSegment) throw new JsonPathError(`invalid path '${path}'`);
  return tokens;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function walk(value: unknown, tokens: readonly Token[]): unknown {
  const [head, ...rest] = tokens;
  if (head === undefined) return value;
  switch (head.kind) {
    case 'all':
      return Array.isArray(value) ? value.map((item: unknown) => walk(item, rest)) : undefined;
    case 'index':
      return Array.isArray(value) ? walk(value[head.index], rest) : undefined;
    case 'key':
      return isRecord(value) ? walk(value[head.key], rest) : undefined;
  }
}

/** Reads the value at `path`, or `undefined` when any segment is missing. */
export function readPath(value: unknown, path: string): unknown {
  return walk(value, parsePath(path));
}

/** Reads `path` and flattens the result into a list of strings (numbers are stringified). */
export function readStrings(value: unknown, path: string): string[] {
  const flatten = (item: unknown): string[] => {
    if (Array.isArray(item)) return item.flatMap(flatten);
    if (typeof item === 'string') return [item];
    if (typeof item === 'number' || typeof item === 'boolean') return [String(item)];
    return [];
  };
  return flatten(readPath(value, path));
}

/** Reads `path` and flattens the result into a list of non-array values. */
export function readItems(value: unknown, path: string): unknown[] {
  const flatten = (item: unknown): unknown[] => (Array.isArray(item) ? item.flatMap(flatten) : [item]);
  const result = readPath(value, path);
  return result === undefined ? [] : flatten(result).filter((item) => item !== undefined);
}
