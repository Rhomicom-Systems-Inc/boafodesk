import { defineProject } from 'vitest/config';

export default defineProject({
  test: { name: 'netscan', include: ['src/**/*.test.ts'], passWithNoTests: true },
});
