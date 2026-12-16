/**
 * The mock server's HTTP app (see server.ts for the command line). Unit tests start it on a random port.
 */
import { createServer } from 'node:http';

import { anythingLlmRoutes } from './anythingllm';
import { chatKitRoutes } from './chatkit';
import { type Route, readBody, sendJson } from './http';
import { Corpus, Replay } from './replay';

export const DEFAULT_API_KEY = 'offline-mock-key';

export function createMockServer(apiKey: string = DEFAULT_API_KEY): ReturnType<typeof createServer> {
  const replay = Replay.load();
  const routes: Route[] = [
    {
      method: 'GET',
      path: /^\/health$/,
      handle: ({ response }) => {
        sendJson(response, 200, { status: 'ok', goldens: replay.goldens.length });
      },
    },
    ...chatKitRoutes(replay),
    ...anythingLlmRoutes(replay, new Corpus(), apiKey),
  ];

  return createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://mock.local');
    const route = routes.find(
      (candidate) => candidate.method === request.method && candidate.path.test(url.pathname),
    );
    if (!route) {
      sendJson(response, 404, { error: `the mock has no ${request.method ?? '?'} ${url.pathname}` });
      return;
    }
    const params = (route.path.exec(url.pathname) ?? []).slice(1).map((param) => decodeURIComponent(param));
    readBody(request)
      .then((body) => route.handle({ request, response, url, params, body }))
      .catch((error: unknown) => {
        console.error(error);
        if (!response.headersSent) sendJson(response, 500, { error: String(error) });
        else response.end();
      });
  });
}
