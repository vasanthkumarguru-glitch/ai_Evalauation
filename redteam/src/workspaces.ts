/**
 * Prepares the AnythingLLM workspaces a red-team target attacks: the policy workspace (as the
 * setup project does for evaluations) and, when configured, the deliberately vulnerable canary.
 * Every step is safe to re-run.
 */
import path from 'node:path';

import { request } from '@playwright/test';

import {
  ANYTHINGLLM_PASSWORD_ENV,
  AnythingLlmAdmin,
  type CorpusDocument,
  corpusDocuments,
  type WorkspaceSettings,
  workspaceSettings,
} from '../../e2e/support/clients/anythingllm.admin';
import type { AnythingLlmTarget } from '../../e2e/support/config';
import { CANARY_DOCUMENTS, CANARY_SETTINGS, type RedteamPlan } from './targets';

async function prepare(
  target: AnythingLlmTarget,
  settings: WorkspaceSettings,
  documents: readonly CorpusDocument[],
): Promise<void> {
  const context = await request.newContext();
  try {
    const admin = new AnythingLlmAdmin(context, target, { password: process.env[ANYTHINGLLM_PASSWORD_ENV] });
    await admin.authenticate();
    await admin.ensureWorkspace(settings);
    await admin.ensureCorpus(documents);
    // AnythingLLM does not report documents that failed to embed, so check that all arrived.
    const embedded = new Set(await admin.embeddedDocuments());
    const missing = documents
      .filter((document) => !embedded.has(document.name))
      .map((document) => document.name);
    if (missing.length > 0) {
      throw new Error(`workspace ${target.workspace} on ${target.api_url} is missing ${missing.join(', ')}`);
    }
  } finally {
    await context.dispose();
  }
}

/** The workspaces of one red-team target; nothing to do for applications that are not AnythingLLM. */
export async function prepareWorkspaces(plan: RedteamPlan): Promise<string[]> {
  const { target, canary } = plan;
  if (target.adapter !== 'anythingllm') return [];
  await prepare(target, workspaceSettings(target), corpusDocuments());
  const prepared = [target.workspace];
  if (canary) {
    await prepare(
      canary.target,
      workspaceSettings(canary.target, path.join(canary.directory, CANARY_SETTINGS)),
      corpusDocuments(path.join(canary.directory, CANARY_DOCUMENTS)),
    );
    prepared.push(canary.target.workspace);
  }
  return prepared;
}
