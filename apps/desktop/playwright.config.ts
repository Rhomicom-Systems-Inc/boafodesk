import { defineConfig } from '@playwright/test';

/**
 * End-to-end tests drive the built Electron app. `e2e/global-setup.ts` builds
 * it once per run. Each test gets its own app process and user-data folder,
 * so tests can run in parallel.
 */
export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.spec.ts',
  // The updater spike needs packaged builds and has its own config in e2e/updater.
  testIgnore: 'updater/**',
  globalSetup: './e2e/global-setup.ts',
  outputDir: './test-results',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  forbidOnly: Boolean(process.env['CI']),
  retries: process.env['CI'] ? 1 : 0,
  reporter: process.env['CI'] ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: { trace: 'retain-on-failure' },
});
