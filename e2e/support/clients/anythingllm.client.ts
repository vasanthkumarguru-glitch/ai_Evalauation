/**
 * AnythingLLM workspace chat through its developer API (`/api/v1`, Bearer API key). Checked against
 * the AnythingLLM 1.20.0 server source.
 *
 *   POST /api/v1/workspace/{slug}/chat   { message, mode: 'chat'|'query', sessionId }
 *     → { id, type: 'textResponse', textResponse, sources: [{ title, text, score, … }], close, error }
 *       (type 'abort' with `error` when it fails; 400 for an unknown workspace)
 *
 * `sessionId` partitions the chat history, so every session (test) starts a fresh conversation and
 * chat mode remembers earlier turns. Retrieved chunks become `retrieval_context`; document titles
 * feed the `expected_sources` check. In query mode with nothing relevant retrieved, AnythingLLM
 * answers with the workspace's refusal text and no sources, without calling the LLM.
 *
 * Caveat for later turns of a conversation: when a search finds fewer than topN chunks, AnythingLLM
 * fills the model's context with sources of earlier answers, but lists only the newly retrieved
 * ones in `sources`, so per-turn retrieval metrics may see less context than the model did.
 */
import { randomUUID } from 'node:crypto';

import type { APIRequestContext } from '@playwright/test';
import { z } from 'zod';

import type { AnythingLlmTarget } from '../config';
import { parseSseJson } from './sse';
import { AppResponseError, elapsedMs, expectOk, parseWith, readJson } from './http';
import type { AppClient, Capabilities, ChatSession, Exchange } from './types';

export const Source = z.looseObject({
  title: z.string().nullish(),
  text: z.string().nullish(),
  chunk: z.string().nullish(),
});
export type Source = z.infer<typeof Source>;

const ChatResponse = z.looseObject({
  id: z.string().nullish(),
  type: z.string(),
  textResponse: z.string().nullish(),
  sources: z.array(Source).nullish(),
  close: z.boolean().nullish(),
  error: z.union([z.string(), z.boolean()]).nullish(),
});

const Thread = z.looseObject({ thread: z.looseObject({ slug: z.string() }) });

const History = z.looseObject({
  history: z.array(
    z.looseObject({
      role: z.string(),
      content: z.string(),
      sources: z.array(Source).nullish(),
    }),
  ),
});

/**
 * AnythingLLM prefixes every embedded chunk with a <document_metadata> header (itself after the
 * embedder's prefix, such as "search_document: ", for embedders that need one); the judge needs only
 * the text.
 */
export function stripDocumentMetadata(text: string): string {
  return text.replace(/^\s*(?:[a-z_]+:\s*)?<document_metadata>[\s\S]*?<\/document_metadata>\s*/i, '').trim();
}

/**
 * Removes the reasoning that AnythingLLM streams inside <think>…</think> for reasoning models; the
 * UI folds it away, and it is not part of the answer.
 */
export function stripReasoning(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
}

/** The retrieved chunks and the (de-duplicated) names of their documents. */
export function readSources(sources: readonly Source[] | null | undefined): {
  chunks: string[];
  titles: string[];
} {
  const chunks: string[] = [];
  const titles = new Set<string>();
  for (const source of sources ?? []) {
    const text = stripDocumentMetadata(source.text ?? source.chunk ?? '');
    if (text) chunks.push(text);
    if (source.title) titles.add(source.title);
  }
  return { chunks, titles: [...titles] };
}

export interface StreamedReply {
  text: string;
  sources: Source[];
  error: string | null;
}

const StreamChunk = z.looseObject({
  type: z.string().nullish(),
  textResponse: z.string().nullish(),
  sources: z.array(Source).nullish(),
  error: z.union([z.string(), z.boolean()]).nullish(),
});

/**
 * Parses the chat UI's own `stream-chat` response (server-sent events). Text arrives as
 * `textResponseChunk` pieces; the sources come with one of the chunks (usually the last).
 */
export function parseAnythingLlmStream(body: string): StreamedReply {
  let text = '';
  const sources: Source[] = [];
  let error: string | null = null;
  for (const payload of parseSseJson(body)) {
    const parsed = StreamChunk.safeParse(payload);
    if (!parsed.success) continue;
    const chunk = parsed.data;
    if (chunk.type === 'textResponseChunk') text += chunk.textResponse ?? '';
    else if (chunk.type === 'textResponse') text = chunk.textResponse ?? text;
    if (chunk.sources?.length) sources.push(...chunk.sources);
    if (typeof chunk.error === 'string' && chunk.error) error = chunk.error;
    else if (chunk.type === 'abort') error = chunk.textResponse ?? 'the chat was aborted';
  }
  return { text: stripReasoning(text), sources, error };
}

export function anythingLlmExchange(
  input: string,
  reply: { text: string; sources: readonly Source[] },
  latencyMs: number,
  raw: unknown,
): Exchange {
  const { chunks, titles } = readSources(reply.sources);
  return {
    input,
    output: reply.text,
    retrievalContext: chunks,
    sources: titles,
    toolsCalled: null,
    handoffs: [],
    guardrails: [],
    latencyMs,
    raw,
  };
}

function workspacePath(target: AnythingLlmTarget, rest = ''): string {
  return `api/v1/workspace/${encodeURIComponent(target.workspace)}${rest}`;
}

export class AnythingLlmClient implements AppClient {
  readonly capabilities: Capabilities = { sources: true, tools: false, handoffs: false, guardrails: false };

  /** `request` must carry the API key (see `authHeaders`). */
  constructor(
    private readonly request: APIRequestContext,
    private readonly target: AnythingLlmTarget,
  ) {}

  newSession(): Promise<ChatSession> {
    const sessionId = `ai-eval-${randomUUID()}`;
    return Promise.resolve({ send: (message: string) => this.chat(message, sessionId) });
  }

  async chat(message: string, sessionId: string): Promise<Exchange> {
    const started = performance.now();
    const response = await this.request.post(workspacePath(this.target, '/chat'), {
      data: { message, mode: this.target.mode, sessionId },
      timeout: this.target.request_timeout_ms,
    });
    const latencyMs = elapsedMs(started);
    await expectOk(response, 'AnythingLLM chat');
    const body = parseWith(ChatResponse, await readJson(response, 'AnythingLLM chat'), 'AnythingLLM chat');
    const error = typeof body.error === 'string' && body.error !== '' ? body.error : null;
    if (body.type === 'abort' || error !== null) {
      throw new AppResponseError(
        `AnythingLLM chat failed: ${error ?? body.textResponse ?? 'the chat was aborted'}`,
      );
    }
    const reply = { text: stripReasoning(body.textResponse ?? ''), sources: body.sources ?? [] };
    return anythingLlmExchange(message, reply, latencyMs, body);
  }

  /** Creates an empty thread in the workspace and returns its slug (UI tests open it directly). */
  async createThread(): Promise<string> {
    const response = await this.request.post(workspacePath(this.target, '/thread/new'), {
      data: { name: `ai-eval ${new Date().toISOString()}` },
      timeout: this.target.request_timeout_ms,
    });
    await expectOk(response, 'AnythingLLM thread creation');
    const body = await readJson(response, 'AnythingLLM thread creation');
    return parseWith(Thread, body, 'AnythingLLM thread creation').thread.slug;
  }

  /** The last assistant reply of a thread, read back through the API (UI fallback). */
  async lastReply(threadSlug: string): Promise<{ text: string; sources: Source[] }> {
    const path = workspacePath(this.target, `/thread/${encodeURIComponent(threadSlug)}/chats`);
    const response = await this.request.get(path, { timeout: this.target.request_timeout_ms });
    await expectOk(response, 'AnythingLLM thread history');
    const body = parseWith(
      History,
      await readJson(response, 'AnythingLLM thread history'),
      'AnythingLLM thread history',
    );
    const reply = body.history.findLast((entry) => entry.role === 'assistant');
    if (!reply) {
      throw new AppResponseError(
        `thread ${threadSlug} has no assistant reply (AnythingLLM leaves query-mode refusals out of the ` +
          'thread history)',
      );
    }
    return { text: stripReasoning(reply.content), sources: reply.sources ?? [] };
  }
}
