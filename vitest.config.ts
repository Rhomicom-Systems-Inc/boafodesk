import { defineConfig } from 'vitest/config';

// Each package with tests has its own vitest config. This file runs them all.
export default defineConfig({
  test: {
    projects: ['packages/*/vitest.config.ts', 'apps/*/vitest.config.ts'],
    passWithNoTests: true,
  },
});
