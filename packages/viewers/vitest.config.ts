import { defineProject } from 'vitest/config';

export default defineProject({
  test: { name: 'viewers', include: ['src/**/*.test.ts'], passWithNoTests: true },
});
