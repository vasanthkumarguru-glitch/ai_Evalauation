/**
 * Prepares an AnythingLLM instance for evaluation. Used only by the setup project; every step can
 * be re-run safely. Checked against the AnythingLLM 1.20.0 server source.
 *
 * Developer API (Bearer API key; a wrong key gets 403):
 *   GET  /api/v1/auth                                  → { authenticated }
 *   GET  /api/v1/workspace/{slug}                      → { workspace: [{ slug, documents: [{ docpath, metadata }] }] }
 *                                                         (an unknown slug gets 200 with `workspace: []`)
 *   POST /api/v1/workspace/new { name }                → { workspace: { slug } }  (slug = slugified name)
 *   POST /api/v1/workspace/{slug}/update { settings }  → { workspace }
 *   POST /api/v1/document/upload (multipart `file`)    → { documents: [{ location }] }
 *   POST /api/v1/workspace/{slug}/update-embeddings { adds, deletes }
 *                                                         (does not report documents that failed to embed)
 * Internal API used by the web UI (no auth on an instance without a password, else a session token):
 *   POST /api/request-token { password }               → { valid, token, message }
 *   POST /api/system/generate-api-key { name }         → { apiKey: { secret } }  (refused in multi-user mode)
 *   GET  /api/onboarding                               → { onboardingComplete }
 *   POST /api/onboarding                               marks onboarding complete; until then every page
 *                                                         of the UI redirects to /onboarding
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

import type { APIRequestContext } from '@playwright/test';
import { z } from 'zod';

import { type AnythingLlmTarget, enabledApplications, type ResolvedRun } from '../config';
import { fromRepoRoot } from '../env';
import { storedApiKey, storeApiKey } from './api-keys';
import { AppResponseError, asBaseUrl, expectOk, isRecord, maybeJson, parseWith, readJson } from './http';

/** The ACME Air policy corpus every sample workspace is built from. */
export const CORPUS_DIR = fromRepoRoot('sample-apps/anythingllm/corpus');
/** Persona prompt, temperature and retrieval settings of the sample workspaces. */
export const WORKSPACE_SETTINGS_FILE = fromRepoRoot('sample-apps/anythingllm/workspace-settings.json');

const Document = z.looseObject({ docpath: z.string().nullish(), metadata: z.unknown().optional() });
const Workspace = z.looseObject({
  slug: z.string(),
  documents: z.array(Document).nullish(),
});
type Workspace = z.infer<typeof Workspace>;
// Depending on the version, the workspace comes as an object or as a one-element array.
const WorkspaceResponse = z.looseObject({ workspace: z.union([z.array(Workspace), Workspace]).nullish() });
const Upload = z.looseObject({ documents: z.array(z.looseObject({ location: z.string() })) });
const GeneratedKey = z.looseObject({ apiKey: z.looseObject({ secret: z.string().min(1) }) });
const SessionToken = z.looseObject({
  valid: z.boolean(),
  token: z.string().nullish(),
  message: z.string().nullish(),
});
const Onboarding = z.looseObject({ onboardingComplete: z.boolean() });
const Settings = z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()]));

/** Name of the API keys the setup creates, so they can be told apart in Settings → Developer API. */
export const GENERATED_KEY_NAME = 'ai-eval setup';
/** Environment variable with the password of a password-protected (single-user) instance. */
export const ANYTHINGLLM_PASSWORD_ENV = 'ANYTHINGLLM_PASSWORD';

export type WorkspaceSettings = z.infer<typeof Settings>;

export interface CorpusDocument {
  /** File name, which AnythingLLM reports as the document title in chat sources. */
  name: string;
  file: string;
}

export type KeySource = 'environment' | 'stored' | 'generated';

/** The corpus documents (Markdown files), in a stable order. */
export function corpusDocuments(dir: string = CORPUS_DIR): CorpusDocument[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith('.md'))
    .sort()
    .map((name) => ({ name, file: path.join(dir, name) }));
}

/** The workspace settings for a target: the shared persona and retrieval settings, plus its chat mode. */
export function workspaceSettings(
  target: AnythingLlmTarget,
  file: string = WORKSPACE_SETTINGS_FILE,
): WorkspaceSettings {
  const settings = parseWith(Settings, JSON.parse(readFileSync(file, 'utf8')), path.basename(file));
  // The UI answers in the workspace's chat mode; the API passes `mode` with every message.
  return { ...settings, chatMode: target.mode };
}

/**
 * The AnythingLLM workspaces used by enabled applications, once per instance and workspace. When
 * two applications share a workspace, the first one's chat mode is the workspace's chat mode.
 */
export function anythingLlmTargets(run: ResolvedRun): AnythingLlmTarget[] {
  const seen = new Set<string>();
  return enabledApplications(run).flatMap(({ app }) => {
    const target = run.config.applications[app]?.target;
    if (target?.adapter !== 'anythingllm') return [];
    const key = `${asBaseUrl(target.api_url)} ${target.workspace}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [target];
  });
}

/**
 * The AnythingLLM instances that enabled applications run UI tests on, one target per instance
 * (their UI needs onboarding to be complete).
 */
export function anythingLlmUiInstances(run: ResolvedRun): AnythingLlmTarget[] {
  const seen = new Set<string>();
  return enabledApplications(run).flatMap(({ app }) => {
    const config = run.config.applications[app];
    if (!config?.interfaces.ui || config.target.adapter !== 'anythingllm') return [];
    const instance = asBaseUrl(config.target.api_url);
    if (seen.has(instance)) return [];
    seen.add(instance);
    return [config.target];
  });
}

/** The name a stored document was uploaded under: its metadata title, else its file name. */
export function documentName(document: z.infer<typeof Document>): string | null {
  const metadata = maybeJson(document.metadata);
  if (isRecord(metadata) && typeof metadata.title === 'string' && metadata.title) return metadata.title;
  if (!document.docpath) return null;
  // Uploaded files are stored as `custom-documents/<file name>-<uuid>.json`.
  return path.posix
    .basename(document.docpath)
    .replace(/-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.json$/i, '');
}

export interface AdminOptions {
  /** The instance's password (single-user mode), for its internal API. */
  password?: string | undefined;
}

export class AnythingLlmAdmin {
  private key: string | undefined;
  private session: Promise<string | null> | undefined;

  /** `request` needs no base URL or headers: the admin adds both. */
  constructor(
    private readonly request: APIRequestContext,
    private readonly target: AnythingLlmTarget,
    private readonly options: AdminOptions = {},
  ) {}

  private url(rest: string): string {
    return new URL(rest, asBaseUrl(this.target.api_url)).toString();
  }

  private headers(): Record<string, string> {
    return this.key ? { Authorization: `Bearer ${this.key}` } : {};
  }

  private workspacePath(rest = ''): string {
    return `api/v1/workspace/${encodeURIComponent(this.target.workspace)}${rest}`;
  }

  /**
   * Picks the API key: `$<api_key_env>`, else the key stored for this instance, else (on a fresh
   * local instance without a password) a newly generated one, which is stored for the test projects.
   */
  async authenticate(): Promise<KeySource> {
    const { api_key_env: envName, api_url: baseUrl } = this.target;
    const fromEnv = process.env[envName];
    if (fromEnv) {
      this.key = fromEnv;
      if (await this.isAuthorized()) return 'environment';
      throw new AppResponseError(
        `${envName} is not a valid API key for ${baseUrl} (GET /api/v1/auth refused it).`,
      );
    }
    const stored = storedApiKey(baseUrl);
    if (stored) {
      this.key = stored;
      if (await this.isAuthorized()) return 'stored';
    }
    this.key = await this.generateApiKey();
    if (!(await this.isAuthorized())) {
      throw new AppResponseError(
        `AnythingLLM generated an API key that ${baseUrl}/api/v1/auth does not accept.`,
      );
    }
    storeApiKey(baseUrl, this.key);
    return 'generated';
  }

  private async isAuthorized(): Promise<boolean> {
    const response = await this.request.get(this.url('api/v1/auth'), {
      headers: this.headers(),
      timeout: this.target.request_timeout_ms,
    });
    if (response.status() === 401 || response.status() === 403) return false;
    await expectOk(response, 'AnythingLLM auth check');
    const body = await readJson(response, 'AnythingLLM auth check');
    return isRecord(body) && body.authenticated === true;
  }

  private async generateApiKey(): Promise<string> {
    const response = await this.request.post(this.url('api/system/generate-api-key'), {
      headers: await this.internalHeaders(),
      data: { name: GENERATED_KEY_NAME },
      timeout: this.target.request_timeout_ms,
    });
    if (!response.ok()) {
      const reason = this.options.password
        ? 'multi-user mode'
        : `a password or multi-user mode; for a password, set ${ANYTHINGLLM_PASSWORD_ENV}`;
      throw new AppResponseError(
        `${this.target.api_key_env} is not set, and ${this.target.api_url} does not let the setup generate an ` +
          `API key (HTTP ${response.status()}: it has ${reason}). Create one in Settings → Developer API ` +
          `and add it to .env as ${this.target.api_key_env}.`,
      );
    }
    return parseWith(GeneratedKey, await readJson(response, 'API key generation'), 'API key generation')
      .apiKey.secret;
  }

  /**
   * A session token for the internal API, signed in with the instance password; null without a
   * password (an instance without one needs no token).
   */
  private sessionToken(): Promise<string | null> {
    const { password } = this.options;
    if (!password) return Promise.resolve(null);
    this.session ??= (async () => {
      const response = await this.request.post(this.url('api/request-token'), {
        data: { password },
        timeout: this.target.request_timeout_ms,
      });
      // A wrong password gets 401 with `valid: false` and a message.
      if (response.status() !== 401) await expectOk(response, 'AnythingLLM sign-in');
      const body = parseWith(SessionToken, await readJson(response, 'sign-in'), 'AnythingLLM sign-in');
      if (!body.valid || !body.token) {
        throw new AppResponseError(
          `${this.target.api_url} refused ${ANYTHINGLLM_PASSWORD_ENV}: ${body.message ?? 'invalid password'}`,
        );
      }
      return body.token;
    })();
    return this.session;
  }

  private async internalHeaders(): Promise<Record<string, string>> {
    const token = await this.sessionToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  }

  /**
   * Marks the instance's onboarding complete, which its web UI needs: until then every page
   * redirects to /onboarding. Instances that finished onboarding are left alone.
   */
  async ensureOnboardingComplete(): Promise<'already complete' | 'marked complete'> {
    if (await this.onboardingComplete()) return 'already complete';
    const response = await this.request.post(this.url('api/onboarding'), {
      headers: await this.internalHeaders(),
      timeout: this.target.request_timeout_ms,
    });
    if (response.status() === 401 && !this.options.password) {
      throw new AppResponseError(
        `${this.target.api_url} has a password: set ${ANYTHINGLLM_PASSWORD_ENV} so the setup can finish ` +
          'its onboarding (or finish onboarding once in the browser).',
      );
    }
    await expectOk(response, 'AnythingLLM onboarding');
    return 'marked complete';
  }

  async onboardingComplete(): Promise<boolean> {
    const response = await this.request.get(this.url('api/onboarding'), {
      timeout: this.target.request_timeout_ms,
    });
    await expectOk(response, 'AnythingLLM onboarding status');
    const body = await readJson(response, 'onboarding status');
    return parseWith(Onboarding, body, 'AnythingLLM onboarding status').onboardingComplete;
  }

  async findWorkspace(): Promise<Workspace | null> {
    const response = await this.request.get(this.url(this.workspacePath()), {
      headers: this.headers(),
      timeout: this.target.request_timeout_ms,
    });
    // 1.20.0 answers an unknown slug with 200 and an empty list; 404 covers other versions.
    if (response.status() === 404) return null;
    await expectOk(response, `AnythingLLM workspace ${this.target.workspace}`);
    const body = parseWith(
      WorkspaceResponse,
      await readJson(response, 'AnythingLLM workspace'),
      'AnythingLLM workspace',
    );
    const workspace = Array.isArray(body.workspace) ? body.workspace[0] : body.workspace;
    return workspace ?? null;
  }

  /** Creates the workspace when it does not exist yet, then applies the settings. */
  async ensureWorkspace(settings: WorkspaceSettings): Promise<'created' | 'updated'> {
    const existing = await this.findWorkspace();
    if (existing === null) await this.createWorkspace();
    const response = await this.request.post(this.url(this.workspacePath('/update')), {
      headers: this.headers(),
      data: settings,
      timeout: this.target.request_timeout_ms,
    });
    await expectOk(response, `AnythingLLM workspace update (${this.target.workspace})`);
    return existing === null ? 'created' : 'updated';
  }

  private async createWorkspace(): Promise<void> {
    const { workspace: slug } = this.target;
    const response = await this.request.post(this.url('api/v1/workspace/new'), {
      headers: this.headers(),
      data: { name: slug },
      timeout: this.target.request_timeout_ms,
    });
    await expectOk(response, `AnythingLLM workspace creation (${slug})`);
    const body = parseWith(WorkspaceResponse, await readJson(response, 'new workspace'), 'new workspace');
    const created = Array.isArray(body.workspace) ? body.workspace[0] : body.workspace;
    if (created?.slug !== slug) {
      throw new AppResponseError(
        `AnythingLLM created the workspace as '${created?.slug ?? '?'}' instead of '${slug}'. ` +
          'Use a lowercase slug of letters, digits and hyphens for target.workspace.',
      );
    }
  }

  /** Names of the documents embedded in the workspace. */
  async embeddedDocuments(): Promise<string[]> {
    const workspace = await this.findWorkspace();
    return (workspace?.documents ?? []).flatMap((document) => documentName(document) ?? []);
  }

  /**
   * Uploads and embeds the documents the workspace does not have yet (all of them with `reembed`,
   * after removing the old copies). Returns the names that were embedded.
   */
  async ensureCorpus(documents: readonly CorpusDocument[], reembed = false): Promise<string[]> {
    const workspace = await this.findWorkspace();
    if (workspace === null) throw new AppResponseError(`workspace ${this.target.workspace} does not exist`);
    const stored = workspace.documents ?? [];
    const wanted = new Set(documents.map((document) => document.name));
    const deletes = reembed
      ? stored
          .filter((document) => wanted.has(documentName(document) ?? ''))
          .flatMap((document) => document.docpath ?? [])
      : [];
    const present = new Set(reembed ? [] : stored.flatMap((document) => documentName(document) ?? []));
    const missing = documents.filter((document) => !present.has(document.name));
    if (missing.length === 0 && deletes.length === 0) return [];

    const adds: string[] = [];
    for (const document of missing) adds.push(await this.upload(document));
    const response = await this.request.post(this.url(this.workspacePath('/update-embeddings')), {
      headers: this.headers(),
      data: { adds, deletes },
      timeout: 600_000, // embedding runs synchronously
    });
    await expectOk(response, `AnythingLLM embedding into ${this.target.workspace}`);
    return missing.map((document) => document.name);
  }

  private async upload(document: CorpusDocument): Promise<string> {
    const response = await this.request.post(this.url('api/v1/document/upload'), {
      headers: this.headers(),
      multipart: {
        file: { name: document.name, mimeType: 'text/markdown', buffer: readFileSync(document.file) },
      },
      timeout: 120_000,
    });
    await expectOk(response, `AnythingLLM upload of ${document.name}`);
    const [uploaded] = parseWith(
      Upload,
      await readJson(response, 'upload'),
      `upload of ${document.name}`,
    ).documents;
    if (!uploaded) throw new AppResponseError(`AnythingLLM stored nothing for ${document.name}`);
    return uploaded.location;
  }
}
