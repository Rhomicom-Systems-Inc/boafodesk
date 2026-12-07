import { defineProject } from 'vitest/config';

export default defineProject({
  test: { name: 'ssh', include: ['src/**/*.test.ts'], passWithNoTests: true },
});
