/**
 * Goldens for the specs. Specs are generated from the datasets: one test per golden, titled with
 * the golden's id and tagged so subsets can be selected with `--grep`:
 *
 *   @<app> @<interface> plus the golden's own tags, e.g. @smoke @regression @guardrail
 */
import { type AppType, type Golden, type Interface, loadEvalConfig } from '../config';

/** The golden tag that selects UI journeys; on a test it is already expressed by `@ui`. */
const UI_JOURNEY_TAG = 'ui';

/**
 * The goldens a project runs: all of them through the API, and only the critical journeys tagged
 * `ui` in the browser (the test pyramid: broad API coverage, few UI tests).
 */
export function goldensFor(app: AppType, iface: Interface): Golden[] {
  const dataset = loadEvalConfig().datasets[app];
  if (!dataset) return []; // the application is disabled, so no project runs this spec
  const goldens = [...dataset.goldens];
  return iface === 'ui' ? goldens.filter((golden) => golden.tags.includes(UI_JOURNEY_TAG)) : goldens;
}

export function testTags(app: AppType, iface: Interface, golden: Golden): string[] {
  const own = golden.tags.filter((tag) => tag !== UI_JOURNEY_TAG).map((tag) => `@${tag}`);
  return [...new Set([`@${app}`, `@${iface}`, ...own])];
}
