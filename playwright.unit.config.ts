/**
 * Unit tests of the TypeScript framework code (parsers, adapters, checks, project generation).
 * They need no application, browser, API key or scoring service.
 *
 *   npm run test:unit
 */
import { defineConfig } from '@playwright/test';

import { isCI } from './e2e/support/env';

export default defineConfig({
  testDir: 'e2e/unit',
  testMatch: '**/*.test.ts',
  fullyParallel: true,
  forbidOnly: isCI,
  reporter: isCI ? [['github'], ['list']] : 'list',
});
