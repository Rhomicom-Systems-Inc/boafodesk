import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'editor-code',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    environment: 'jsdom',
    passWithNoTests: true,
    setupFiles: ['src/test-setup.ts'],
  },
});
