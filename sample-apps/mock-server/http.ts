import type { IncomingMessage, ServerResponse } from 'node:http';

export interface RequestContext {
  request: IncomingMessage;
  response: ServerResponse;
  url: URL;
  /** Capture groups of the route's path pattern, URL-decoded. */
  params: string[];
  body: Buffer;
}

export interface Route {
  method: 'GET' | 'POST';
  path: RegExp;
  handle(context: RequestContext): void | Promise<void>;
}

export async function readBody(request: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/** The JSON body, or null when it is missing or not JSON. */
export function jsonBody(context: RequestContext): unknown {
  try {
    return JSON.parse(context.body.toString('utf8')) as unknown;
  } catch {
    return null;
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function sendJson(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

/** Writes a complete server-sent event stream: one `data:` event per payload. */
export function sendEventStream(response: ServerResponse, events: readonly unknown[]): void {
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  for (const event of events) response.write(`data: ${JSON.stringify(event)}\n\n`);
  response.end();
}

/** Splits a text into a few streaming deltas, the way a model streams its answer. */
export function deltas(text: string, size = 24): string[] {
  const pieces: string[] = [];
  for (let start = 0; start < text.length; start += size) pieces.push(text.slice(start, start + size));
  return pieces;
}
