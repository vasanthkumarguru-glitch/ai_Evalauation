/**
 * AnythingLLM's workspace chat UI (locators checked against the 1.20.0 frontend source).
 *
 * Every test opens a new, empty thread (created through the API), so no test sees another test's
 * chat history. The answer and its sources are read from the UI's own `stream-chat` response, i.e.
 * exactly what the browser received; if the browser cannot hand the streamed body back, the reply
 * is read back from the thread through the API.
 *
 * The UI answers in the workspace's own chat mode (chat or query), which the setup project sets
 * from `target.mode`.
 */
import { expect, type Locator, type Page } from '@playwright/test';

import {
  type AnythingLlmClient,
  anythingLlmExchange,
  parseAnythingLlmStream,
} from '../clients/anythingllm.client';
import { AppResponseError, elapsedMs } from '../clients/http';
import type { ChatSession, Exchange } from '../clients/types';
import type { AnythingLlmTarget } from '../config';
import type { Observation } from '../observation';
import { type ChatUi, expectAnswersVisible } from './chat-ui';

export class AnythingLlmChatPage implements ChatUi {
  readonly prompt: Locator;
  /** Shown only while no answer is streaming (a "Stop generating" button takes its place). */
  readonly sendButton: Locator;

  constructor(
    private readonly page: Page,
    private readonly target: AnythingLlmTarget,
    private readonly api: AnythingLlmClient,
  ) {
    this.prompt = page.getByPlaceholder('Send a message');
    this.sendButton = page.getByRole('button', { name: 'Send prompt message to workspace' });
  }

  /** Opens a new, empty thread of the target workspace. */
  async open(): Promise<ChatSession> {
    const thread = await this.api.createThread();
    const workspace = encodeURIComponent(this.target.workspace);
    await this.page.goto(`workspace/${workspace}/t/${encodeURIComponent(thread)}`);
    await expect(this.prompt).toBeEditable();
    return { send: (message: string) => this.send(message, thread) };
  }

  private async send(message: string, thread: string): Promise<Exchange> {
    const streamed = this.page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' && new URL(response.url()).pathname.endsWith('/stream-chat'),
      { timeout: this.target.request_timeout_ms },
    );
    const started = performance.now();
    await this.prompt.fill(message);
    // Unlike Enter, which the UI ignores while an answer is still streaming, clicking the send
    // button waits until it is back and enabled.
    await this.sendButton.click();
    const response = await streamed;
    const failure = await response.finished(); // the stream ends with the complete answer
    const latencyMs = elapsedMs(started);
    if (failure) throw new AppResponseError(`AnythingLLM chat stream failed: ${failure.message}`);
    const body = await response.text().catch(() => '');
    const reply = parseAnythingLlmStream(body);
    if (reply.error !== null) throw new AppResponseError(`AnythingLLM chat failed: ${reply.error}`);
    const answer = reply.text ? reply : await this.api.lastReply(thread);
    return anythingLlmExchange(message, answer, latencyMs, { stream: body });
  }

  async expectAnswersShown(observation: Observation): Promise<void> {
    await expectAnswersVisible(this.page, observation);
  }
}
