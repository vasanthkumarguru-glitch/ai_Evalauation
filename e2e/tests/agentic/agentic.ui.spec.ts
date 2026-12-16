/**
 * The agentic application in the browser: the critical journeys (goldens tagged `ui`) of the agentic dataset.
 * Chat through the web UI, check that each answer is shown, then the same checks and metrics as the
 * API tests.
 */
import { goldensFor, testTags } from '../../support/data/goldens';
import { test } from '../../support/fixtures';
import { observe } from '../../support/observation';

for (const golden of goldensFor('agentic', 'ui')) {
  test(golden.id, { tag: testTags('agentic', 'ui', golden) }, async ({ chatUi, quality }) => {
    const observation = await test.step('chat with the agent in its web UI', async () =>
      observe(golden, await chatUi.open()));

    await test.step('the answers are shown', () => chatUi.expectAnswersShown(observation));

    await test.step('functional checks', () => quality.expectFunctional(golden, observation));

    await test.step('DeepEval metrics', () => quality.expectMetricsToPass(golden, observation));
  });
}
