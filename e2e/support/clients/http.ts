import type { APIResponse } from '@playwright/test';
import { z } from 'zod';

/** An application answered with an error status or a body that does not match its documented shape. */
export class AppResponseError extends Error {
  override name = 'AppResponseError';
}

const SNIPPET = 500;

function snippet(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > SNIPPET ? `${flat.slice(0, SNIPPET)}…` : flat;
}

/** Throws `AppResponseError` (with the start of the body) unless the response status is 2xx. */
export async function expectOk(response: APIResponse, what: string): Promise<void> {
  if (response.ok()) return;
  const body = await response.text().catch(() => '');
  throw new AppResponseError(
    `${what} failed: HTTP ${response.status()} ${response.statusText()} from ${response.url()}\n${snippet(body)}`,
  );
}

/** Response-schema check: parses `data` with `schema` or throws a readable `AppResponseError`. */
export function parseWith<T extends z.ZodType>(schema: T, data: unknown, what: string): z.output<T> {
  const result = schema.safeParse(data);
  if (result.success) return result.data;
  throw new AppResponseError(`${what} does not match the expected schema:\n${z.prettifyError(result.error)}`);
}

/** Parses a JSON body, reporting the body's start when it is not JSON. */
export async function readJson(response: APIResponse, what: string): Promise<unknown> {
  const text = await response.text();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new AppResponseError(`${what} is not JSON:\n${snippet(text)}`);
  }
}

/** A base URL that keeps its path when relative request paths are resolved against it. */
export function asBaseUrl(url: string): string {
  return url.endsWith('/') ? url : `${url}/`;
}

/** A request path relative to the base URL, so a base URL with a path prefix keeps working. */
export function relativePath(path: string): string {
  return path.replace(/^\/+/, '');
}

/** Milliseconds since `start` (from `performance.now()`), rounded. */
export function elapsedMs(start: number): number {
  return Math.round(performance.now() - start);
}

/** Parses a JSON string, returning the value itself when it is not a string or not valid JSON. */
export function maybeJson(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return value;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
