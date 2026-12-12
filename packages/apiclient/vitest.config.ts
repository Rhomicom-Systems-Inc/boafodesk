import { defineProject } from 'vitest/config';

export default defineProject({
  test: { name: 'apiclient', include: ['src/**/*.test.ts'], passWithNoTests: true },
});
