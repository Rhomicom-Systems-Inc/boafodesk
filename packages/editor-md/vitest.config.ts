import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'editor-md',
    include: ['src/**/*.test.ts'],
    environment: 'jsdom',
    passWithNoTests: true,
    setupFiles: ['src/test-setup.ts'],
  },
});
