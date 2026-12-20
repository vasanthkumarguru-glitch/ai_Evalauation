/**
 * Prepares the AnythingLLM workspaces of the enabled applications. The rag and chatbot projects
 * depend on this project, and every step is safe to re-run:
 *
 *   1. API key        $<api_key_env>; else one generated and stored in playwright/.auth/ (gitignored),
 *                     which works on a fresh local instance, or with ANYTHINGLLM_PASSWORD on a
 *                     password-protected one
 *   2. workspace      created if missing; persona prompt, temperature, retrieval settings and chat mode
 *   3. policy corpus  missing documents uploaded and embedded (ANYTHINGLLM_REEMBED=1 re-embeds them all)
 *   4. onboarding     only when UI tests run: marked complete, since until then the UI redirects every
 *                     page to /onboarding
 *   5. UI sign-in     only for a password-protected instance (ANYTHINGLLM_PASSWORD): saves the
 *                     signed-in browser state for the UI projects
 */
import { expect, test as setup } from '@playwright/test';

import {
  ANYTHINGLLM_PASSWORD_ENV,
  AnythingLlmAdmin,
  anythingLlmTargets,
  anythingLlmUiInstances,
  corpusDocuments,
  workspaceSettings,
} from '../../support/clients/anythingllm.admin';
import { loadEvalConfig } from '../../support/config';
import { ANYTHINGLLM_UI_STATE, anythingLlmUiSignIn } from '../../support/projects';

const run = loadEvalConfig();
const corpus = corpusDocuments();
const reembed = process.env.ANYTHINGLLM_REEMBED === '1';
const password = process.env[ANYTHINGLLM_PASSWORD_ENV];

for (const target of anythingLlmTargets(run)) {
  setup(`prepare workspace ${target.workspace} on ${target.api_url}`, async ({ request }) => {
    const admin = new AnythingLlmAdmin(request, target, { password });

    const keySource = await setup.step('API key', () => admin.authenticate());

    setup.info().annotations.push({ type: 'api key', description: `from ${keySource}` });

    await setup.step('workspace settings', () => admin.ensureWorkspace(workspaceSettings(target)));

    await setup.step('policy corpus', async () => {
      const embedded = await admin.ensureCorpus(corpus, reembed);
      setup.info().annotations.push({ type: 'newly embedded', description: JSON.stringify(embedded) });
      // The embedding endpoint does not report failures, so check that every document arrived.
      expect(await admin.embeddedDocuments()).toEqual(expect.arrayContaining(corpus.map((doc) => doc.name)));
    });
  });
}

for (const target of anythingLlmUiInstances(run)) {
  setup(`finish onboarding of the UI on ${target.api_url}`, async ({ request }) => {
    const admin = new AnythingLlmAdmin(request, target, { password });
    const onboarding = await admin.ensureOnboardingComplete();
    setup.info().annotations.push({ type: 'onboarding', description: onboarding });
    expect(await admin.onboardingComplete(), 'the UI opens chats instead of /onboarding').toBe(true);
  });
}

const signIn = anythingLlmUiSignIn(run);
if (signIn) {
  setup('sign in to the AnythingLLM UI', async ({ page }) => {
    // AnythingLLM 1.20.0's password field has neither a placeholder nor a linked label (its eye
    // button is labelled "Hold to show password"), so a CSS locator is the only stable choice.
    const passwordField = page.locator('input[name="password"]');
    await page.goto(new URL('login', signIn.url).toString());
    await passwordField.fill(signIn.password);
    await page.getByRole('button', { name: 'Login', exact: true }).click();
    // A refused password keeps the login form open, with "[003] Invalid password provided".
    await expect(passwordField, `AnythingLLM accepts ${ANYTHINGLLM_PASSWORD_ENV}`).toBeHidden();
    await page.context().storageState({ path: ANYTHINGLLM_UI_STATE });
  });
}
