/**
 * The customer-service agents demo UI: an agent panel on the page and the ChatKit chat in an iframe.
 * It works for other ChatKit-based UIs too, since the chat itself is ChatKit's.
 *
 * A fresh browser context starts a new ChatKit thread with its first message. The answer is read
 * from the UI's own ChatKit stream; tool calls, handoffs and guardrails come from the backend's
 * state endpoint, exactly as in the API tests.
 */
import {
  expect,
  type FrameLocator,
  type Locator,
  type Page,
  type Request,
  type Response,
} from '@playwright/test';

import {
  type ChatKitClient,
  StateCursor,
  chatKitExchange,
  isTurnRequest,
  parseChatKitStream,
} from '../clients/chatkit.client';
import { AppResponseError, elapsedMs } from '../clients/http';
import type { ChatSession, Exchange } from '../clients/types';
import type { ChatKitTarget } from '../config';
import type { Observation } from '../observation';
import { type ChatUi, expectAnswersVisible } from './chat-ui';

function requestJson(request: Request): unknown {
  try {
    return request.postDataJSON() as unknown;
  } catch {
    return null;
  }
}

export class CsAgentsPage implements ChatUi {
  /** ChatKit renders the conversation inside an iframe. */
  readonly chat: FrameLocator;
  readonly composer: Locator;

  constructor(
    private readonly page: Page,
    private readonly target: ChatKitTarget,
    private readonly api: ChatKitClient,
  ) {
    this.chat = page.locator('iframe').first().contentFrame();
    this.composer = this.chat.getByRole('textbox');
  }

  /** A request that starts an assistant turn (a new thread or a new user message). */
  private isTurn(response: Response): boolean {
    const request = response.request();
    return (
      request.method() === 'POST' &&
      new URL(request.url()).pathname.endsWith(this.target.chatkit_path) &&
      isTurnRequest(requestJson(request))
    );
  }

  async open(): Promise<ChatSession> {
    await this.page.goto('./');
    await expect(this.composer).toBeEditable({ timeout: 30_000 }); // ChatKit loads from a CDN
    const cursor = new StateCursor();
    let threadId: string | null = null;

    const send = async (message: string): Promise<Exchange> => {
      const turn = this.page.waitForResponse((response) => this.isTurn(response), {
        timeout: this.target.request_timeout_ms,
      });
      const started = performance.now();
      await this.composer.fill(message);
      await this.composer.press('Enter');
      const response = await turn;
      const failure = await response.finished(); // the stream ends with the complete answer
      const latencyMs = elapsedMs(started);
      if (failure) throw new AppResponseError(`ChatKit stream failed: ${failure.message}`);
      const reply = parseChatKitStream(await response.text().catch(() => ''));
      if (reply.errors.length > 0)
        throw new AppResponseError(`ChatKit stream error: ${reply.errors.join('; ')}`);
      const sent = requestJson(response.request());
      threadId ??= reply.threadId ?? (isTurnRequest(sent) ? (sent.params?.thread_id ?? null) : null);
      if (threadId === null) throw new AppResponseError('could not tell which ChatKit thread the UI used');
      const text = reply.text || (await this.api.lastReply(threadId));
      const state = await this.api.turnState(threadId, cursor);
      return chatKitExchange(message, { ...reply, text }, state, latencyMs);
    };
    return { send };
  }

  async expectAnswersShown(observation: Observation): Promise<void> {
    await expectAnswersVisible(this.chat, observation);
  }
}
