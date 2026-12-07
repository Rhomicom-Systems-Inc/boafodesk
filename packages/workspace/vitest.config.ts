import { defineProject } from 'vitest/config';

export default defineProject({
  test: { name: 'workspace', include: ['src/**/*.test.ts'], passWithNoTests: true },
});
