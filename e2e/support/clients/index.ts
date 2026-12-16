import type { APIRequestContext } from '@playwright/test';

import type { AgenticApplication } from '../config';
import { AnythingLlmClient } from './anythingllm.client';
import { apiKey } from './api-keys';
import { ChatKitClient } from './chatkit.client';
import { HttpJsonClient } from './http-json.client';
import type { AppClient } from './types';

export type Target = AgenticApplication['target'];

export type { AppClient, Capabilities, ChatSession, Exchange, GuardrailResult } from './types';
export { AnythingLlmClient } from './anythingllm.client';
export { ChatKitClient } from './chatkit.client';
export { HttpJsonClient } from './http-json.client';

/** The API client for a target, over a request context created with `authHeaders(target)`. */
export function createAppClient(target: Target, request: APIRequestContext): AppClient {
  switch (target.adapter) {
    case 'anythingllm':
      return new AnythingLlmClient(request, target);
    case 'chatkit':
      return new ChatKitClient(request, target);
    case 'http_json':
      return new HttpJsonClient(request, target);
  }
}

/** Headers every request to the target needs (its API key), read from the environment at run time. */
export function authHeaders(target: Target): Record<string, string> {
  switch (target.adapter) {
    case 'chatkit':
      return {};
    case 'anythingllm': {
      const key = apiKey(target.api_key_env, target.api_url);
      if (!key) {
        throw new Error(
          `${target.api_key_env} is not set. Add an AnythingLLM API key to .env (Settings → Developer API), ` +
            'or let the setup-anythingllm project generate one on a fresh local instance.',
        );
      }
      return { Authorization: `Bearer ${key}` };
    }
    case 'http_json': {
      if (target.api_key_env === null) return {};
      const key = apiKey(target.api_key_env, target.api_url);
      if (!key) throw new Error(`${target.api_key_env} is not set (the API key of ${target.api_url}).`);
      return { [target.auth_header]: target.auth_scheme ? `${target.auth_scheme} ${key}` : key };
    }
  }
}
