/**
 * Offline replay server for the keyless self-test (config/eval.config.offline.yaml).
 *
 * One HTTP server that speaks both sample apps' APIs, the ChatKit backend of the customer-service
 * agents demo and AnythingLLM's developer API, and answers every golden with what the golden
 * expects (see replay.ts). Playwright starts it automatically when an enabled target points at it.
 *
 *   npx tsx sample-apps/mock-server/server.ts [--host 127.0.0.1] [--port 4010]
 *   MOCK_ANYTHINGLLM_API_KEY   the API key it accepts (default: offline-mock-key)
 */
import { parseArgs } from 'node:util';

import { DEFAULT_API_KEY, createMockServer } from './app';

function main(): void {
  const { values } = parseArgs({
    options: { host: { type: 'string', default: '127.0.0.1' }, port: { type: 'string', default: '4010' } },
  });
  const server = createMockServer(process.env.MOCK_ANYTHINGLLM_API_KEY ?? DEFAULT_API_KEY);
  server.listen(Number(values.port), values.host, () => {
    console.log(`mock server (ChatKit + AnythingLLM replay) on http://${values.host}:${values.port}`);
  });
  const stop = (): void => {
    server.close(() => process.exit(0));
    server.closeAllConnections();
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

main();
