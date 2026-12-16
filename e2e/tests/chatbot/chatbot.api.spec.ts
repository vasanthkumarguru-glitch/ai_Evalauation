/**
 * The chatbot through its API: one test per golden in the chatbot dataset.
 * Get the answer, run the golden's functional checks, then score it with the enabled DeepEval metrics.
 */
import { goldensFor, testTags } from '../../support/data/goldens';
import { test } from '../../support/fixtures';
import { observe } from '../../support/observation';

for (const golden of goldensFor('chatbot', 'api')) {
  test(golden.id, { tag: testTags('chatbot', 'api', golden) }, async ({ appClient, quality }) => {
    const observation = await test.step('ask the chatbot through its API', async () =>
      observe(golden, await appClient.newSession()));

    await test.step('functional checks', () => quality.expectFunctional(golden, observation));

    await test.step('DeepEval metrics', () => quality.expectMetricsToPass(golden, observation));
  });
}
