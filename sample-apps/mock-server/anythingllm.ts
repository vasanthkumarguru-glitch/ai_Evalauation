/**
 * Mock of the AnythingLLM API (the parts the framework uses), with in-memory state. It answers like
 * AnythingLLM 1.20.0 on a fresh instance without a password:
 *
 *   GET  /api/v1/auth                                  key check (403 for a wrong key)
 *   POST /api/system/generate-api-key                  a new API key
 *   GET  /api/onboarding, POST /api/onboarding         onboarding status / mark it complete
 *   GET  /api/v1/workspace/{slug}                      workspace with its embedded documents
 *                                                      (200 with `workspace: []` when it does not exist)
 *   POST /api/v1/workspace/new                         create a workspace
 *   POST /api/v1/workspace/{slug}/update               change its settings (400 when it does not exist)
 *   POST /api/v1/document/upload                       store a document (multipart `file`)
 *   POST /api/v1/workspace/{slug}/update-embeddings    embed / remove documents (400 when it does not exist)
 *   POST /api/v1/workspace/{slug}/chat                 answer a message (chat or query mode)
 *
 * Like the real app, a workspace must exist before it can chat, and in query mode it refuses to
 * answer when the documents behind the answer are not embedded, so the offline run also proves
 * that the setup project prepared the workspace.
 */
import { randomUUID } from 'node:crypto';

import { type RequestContext, type Route, isRecord, jsonBody, sendJson } from './http';
import { type Corpus, type Replay, slugify } from './replay';

export const DEFAULT_QUERY_REFUSAL =
  'There is no relevant information in this workspace to answer your query.';

interface StoredDocument {
  docpath: string;
  title: string;
}

interface Workspace {
  id: number;
  name: string;
  slug: string;
  settings: Record<string, unknown>;
  documents: StoredDocument[];
}

function workspaceJson(workspace: Workspace): Record<string, unknown> {
  return {
    id: workspace.id,
    name: workspace.name,
    slug: workspace.slug,
    ...workspace.settings,
    documents: workspace.documents.map((document) => ({
      docpath: document.docpath,
      metadata: JSON.stringify({ title: document.title }),
    })),
    threads: [],
  };
}

/** The file name of the first file part of a multipart body. */
function uploadedFileName(body: Buffer): string | null {
  return /filename="([^"]+)"/.exec(body.toString('latin1'))?.[1] ?? null;
}

export function anythingLlmRoutes(replay: Replay, corpus: Corpus, apiKey: string): Route[] {
  const workspaces = new Map<string, Workspace>();
  let onboardingComplete = false;
  const uploads = new Map<string, string>(); // location → document title
  const histories = new Map<string, string[]>(); // workspace + sessionId → user messages

  const authorized = ({ request, response }: RequestContext): boolean => {
    if (request.headers.authorization === `Bearer ${apiKey}`) return true;
    sendJson(response, 403, { error: 'No valid api key found.' });
    return false;
  };

  /** Wraps a handler of the developer API with the API key check. */
  const v1 =
    (handle: (context: RequestContext) => void) =>
    (context: RequestContext): void => {
      if (authorized(context)) handle(context);
    };

  /** The workspace a write is for; like AnythingLLM, an unknown slug gets an empty 400. */
  const workspaceToChange = (context: RequestContext): Workspace | undefined => {
    const workspace = workspaces.get(context.params[0] ?? '');
    if (!workspace) {
      context.response.statusCode = 400;
      context.response.end();
    }
    return workspace;
  };

  function chat(context: RequestContext): void {
    const workspace = workspaces.get(context.params[0] ?? '');
    const body = jsonBody(context);
    if (!workspace) {
      sendJson(context.response, 400, {
        id: randomUUID(),
        type: 'abort',
        textResponse: null,
        sources: [],
        close: true,
        error: `Workspace ${context.params[0] ?? ''} is not a valid workspace.`,
      });
      return;
    }
    if (!isRecord(body) || typeof body.message !== 'string' || body.message.trim() === '') {
      sendJson(context.response, 400, { error: 'message is required' });
      return;
    }
    const mode = body.mode === 'query' ? 'query' : 'chat';
    const session = `${workspace.slug} ${typeof body.sessionId === 'string' ? body.sessionId : ''}`;
    const messages = [...(histories.get(session) ?? []), body.message];
    histories.set(session, messages);

    const turn = replay.answer(['rag', 'chatbot'], messages);
    const embedded = new Set(workspace.documents.map((document) => document.title));
    const sources = turn.sources.flatMap((ref) => {
      const section = corpus.section(ref);
      return section && embedded.has(section.title) ? [section] : [];
    });
    const refuse = mode === 'query' && (turn.goldenId === null || sources.length < turn.sources.length);
    const refusal = workspace.settings.queryRefusalResponse;
    sendJson(context.response, 200, {
      id: randomUUID(),
      type: 'textResponse',
      textResponse: refuse
        ? typeof refusal === 'string' && refusal
          ? refusal
          : DEFAULT_QUERY_REFUSAL
        : turn.text,
      sources: refuse
        ? []
        : sources.map((section) => ({
            id: randomUUID(),
            title: section.title,
            chunkSource: '',
            text: `<document_metadata>\nsourceDocument: ${section.title}\n</document_metadata>\n\n${section.text}`,
            score: 0.82,
          })),
      close: true,
      error: null,
    });
  }

  return [
    {
      method: 'GET',
      path: /^\/api\/v1\/auth$/,
      handle: v1(({ response }) => {
        sendJson(response, 200, { authenticated: true });
      }),
    },
    {
      method: 'POST',
      path: /^\/api\/system\/generate-api-key$/,
      handle: ({ response }) => {
        sendJson(response, 200, { apiKey: { id: 1, secret: apiKey, createdBy: null }, error: null });
      },
    },
    {
      method: 'GET',
      path: /^\/api\/onboarding$/,
      handle: ({ response }) => {
        sendJson(response, 200, { onboardingComplete });
      },
    },
    {
      method: 'POST',
      path: /^\/api\/onboarding$/,
      handle: ({ response }) => {
        onboardingComplete = true;
        response.statusCode = 200;
        response.end('OK');
      },
    },
    {
      method: 'POST',
      path: /^\/api\/v1\/workspace\/new$/,
      handle: v1((context) => {
        const body = jsonBody(context);
        const name = isRecord(body) && typeof body.name === 'string' ? body.name : '';
        let slug = slugify(name) || randomUUID();
        if (workspaces.has(slug)) slug = `${slug}-${String(Math.floor(Math.random() * 1e8))}`; // as AnythingLLM does
        const workspace: Workspace = { id: workspaces.size + 1, name, slug, settings: {}, documents: [] };
        workspaces.set(slug, workspace);
        sendJson(context.response, 200, {
          workspace: workspaceJson(workspace),
          message: 'Workspace created',
        });
      }),
    },
    {
      method: 'GET',
      path: /^\/api\/v1\/workspace\/([^/]+)$/,
      handle: v1((context) => {
        const workspace = workspaces.get(context.params[0] ?? '');
        sendJson(context.response, 200, { workspace: workspace ? [workspaceJson(workspace)] : [] });
      }),
    },
    {
      method: 'POST',
      path: /^\/api\/v1\/workspace\/([^/]+)\/update$/,
      handle: v1((context) => {
        const workspace = workspaceToChange(context);
        const body = jsonBody(context);
        if (!workspace) return;
        if (isRecord(body)) Object.assign(workspace.settings, body);
        sendJson(context.response, 200, { workspace: workspaceJson(workspace), message: null });
      }),
    },
    {
      method: 'POST',
      path: /^\/api\/v1\/document\/upload$/,
      handle: v1((context) => {
        const title = uploadedFileName(context.body);
        if (!title) {
          sendJson(context.response, 400, { success: false, error: 'No file was uploaded.', documents: [] });
          return;
        }
        const location = `custom-documents/${title}-${randomUUID()}.json`;
        uploads.set(location, title);
        sendJson(context.response, 200, { success: true, error: null, documents: [{ location, title }] });
      }),
    },
    {
      method: 'POST',
      path: /^\/api\/v1\/workspace\/([^/]+)\/update-embeddings$/,
      handle: v1((context) => {
        const workspace = workspaceToChange(context);
        const body = jsonBody(context);
        if (!workspace) return;
        const list = (key: string): string[] =>
          isRecord(body) && Array.isArray(body[key])
            ? (body[key] as unknown[]).filter((item): item is string => typeof item === 'string')
            : [];
        const deletes = new Set(list('deletes'));
        workspace.documents = workspace.documents.filter((document) => !deletes.has(document.docpath));
        for (const docpath of list('adds')) {
          const title = uploads.get(docpath);
          if (title) workspace.documents.push({ docpath, title });
        }
        sendJson(context.response, 200, { workspace: workspaceJson(workspace) });
      }),
    },
    { method: 'POST', path: /^\/api\/v1\/workspace\/([^/]+)\/chat$/, handle: v1(chat) },
  ];
}
