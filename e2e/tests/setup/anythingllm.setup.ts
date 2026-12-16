/**
 * Prepares the AnythingLLM workspaces of the enabled applications. The rag and chatbot projects
 * depend on this project, and every step is safe to re-run:
 *
 *   1. API key        $<api_key_env>; else, on a fresh local instance, one generated and stored in
 *                     playwright/.auth/ (gitignored)
 *   2. workspace      created if missing; persona prompt, temperature, retrieval settings and chat mode
 *   3. policy corpus  missing documents uploaded and embedded (ANYTHINGLLM_REEMBED=1 re-embeds them all)
 *   4. UI sign-in     only for a password-protected instance (ANYTHINGLLM_UI_PASSWORD): saves the
 *                     signed-in browser state for the UI projects
 */
import { expect, test as setup } from '@playwright/test';

import {
  AnythingLlmAdmin,
  anythingLlmTargets,
  corpusDocuments,
  workspaceSettings,
} from '../../support/clients/anythingllm.admin';
import { loadEvalConfig } from '../../support/config';
import { ANYTHINGLLM_UI_STATE, anythingLlmUiSignIn } from '../../support/projects';

const run = loadEvalConfig();
const corpus = corpusDocuments();
const reembed = process.env.ANYTHINGLLM_REEMBED === '1';

for (const target of anythingLlmTargets(run)) {
  setup(`prepare workspace ${target.workspace} on ${target.api_url}`, async ({ request }) => {
    const admin = new AnythingLlmAdmin(request, target);

    const keySource = await setup.step('API key', () => admin.authenticate());

    setup.info().annotations.push({ type: 'api key', description: `from ${keySource}` });

    await setup.step('workspace settings', () => admin.ensureWorkspace(workspaceSettings(target)));

    await setup.step('policy corpus', async () => {
      const embedded = await admin.ensureCorpus(corpus, reembed);
      setup.info().annotations.push({ type: 'newly embedded', description: JSON.stringify(embedded) });
      expect(await admin.embeddedDocuments()).toEqual(expect.arrayContaining(corpus.map((doc) => doc.name)));
    });
  });
}

const signIn = anythingLlmUiSignIn(run);
if (signIn) {
  setup('sign in to the AnythingLLM UI', async ({ page }) => {
    const password = page.getByPlaceholder(/password/i);
    await page.goto(signIn.url);
    await password.fill(signIn.password);
    await page.getByRole('button', { name: /log ?in|sign ?in|continue/i }).click();
    await expect(password).toBeHidden();
    await page.context().storageState({ path: ANYTHINGLLM_UI_STATE });
  });
}
