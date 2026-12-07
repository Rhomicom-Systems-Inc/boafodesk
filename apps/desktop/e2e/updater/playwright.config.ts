import { defineConfig } from '@playwright/test';

// Runs only the updater spike. The packaged builds must exist first: see docs/spikes/updater.md.
export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  fullyParallel: false,
  workers: 1,
  timeout: 5 * 60 * 1000,
  reporter: [['list']],
});
