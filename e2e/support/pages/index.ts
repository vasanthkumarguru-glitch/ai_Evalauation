import type { APIRequestContext, Page } from '@playwright/test';

import { AnythingLlmClient } from '../clients/anythingllm.client';
import { ChatKitClient } from '../clients/chatkit.client';
import type { Target } from '../clients/index';
import { AnythingLlmChatPage } from './anythingllm-chat.page';
import type { ChatUi } from './chat-ui';
import { CsAgentsPage } from './cs-agents.page';

export type { ChatUi } from './chat-ui';
export { AnythingLlmChatPage } from './anythingllm-chat.page';
export { CsAgentsPage } from './cs-agents.page';

/** The page object for a target's web UI; `request` is the target's API context (see fixtures). */
export function chatUiFor(page: Page, target: Target, request: APIRequestContext): ChatUi {
  switch (target.adapter) {
    case 'anythingllm':
      return new AnythingLlmChatPage(page, target, new AnythingLlmClient(request, target));
    case 'chatkit':
      return new CsAgentsPage(page, target, new ChatKitClient(request, target));
    case 'http_json':
      throw new Error('the http_json adapter has no web UI page object; set interfaces.ui to no');
  }
}
