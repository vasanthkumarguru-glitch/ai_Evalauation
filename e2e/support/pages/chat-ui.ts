/**
 * A chat UI driven in the browser. Each page object implements it, so the UI specs are the same for
 * every application: open a new conversation, play the golden through it, check what is shown.
 */
import { expect, type Locator } from '@playwright/test';

import type { ChatSession } from '../clients/types';
import type { Observation } from '../observation';
import { typographicPattern, visibleSnippet } from './snippet';

export interface ChatUi {
  /** Opens the UI on a new, empty conversation and returns a session that chats through it. */
  open(): Promise<ChatSession>;
  /** Web-first check that the UI shows every answer of the observation. */
  expectAnswersShown(observation: Observation): Promise<void>;
}

/**
 * Soft, web-first check that each answer is visible in `root` (a page or the chat's frame). The
 * text may be shown with typographic quotes and dashes (see `typographicPattern`).
 */
export async function expectAnswersVisible(
  root: { getByText(text: RegExp): Locator },
  observation: Observation,
): Promise<void> {
  for (const exchange of observation.exchanges) {
    const snippet = visibleSnippet(exchange.output);
    if (snippet === '') continue; // an empty answer is reported by the functional "answers" check
    await expect
      .soft(root.getByText(typographicPattern(snippet)).last(), `the answer to "${exchange.input}" is shown`)
      .toBeVisible();
  }
}
