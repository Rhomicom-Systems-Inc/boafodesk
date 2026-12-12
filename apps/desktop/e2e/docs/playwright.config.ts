import { defineConfig } from '@playwright/test';

/**
 * Takes the user guide screenshots (`pnpm docs:screenshots`). Not part of the
 * end-to-end tests: it writes PNG files into docs/images/user-guide. Run it on
 * macOS, so fonts render the same each time.
 */
export default defineConfig({
  testDir: '.',
  testMatch: 'user-guide-screenshots.ts',
  globalSetup: '../global-setup.ts',
  outputDir: '../../test-results/docs',
  timeout: 300_000,
  expect: { timeout: 20_000 },
  workers: 1,
  reporter: 'list',
});
