import { defineProject } from 'vitest/config';

export default defineProject({
  test: { name: 'speed', include: ['src/**/*.test.ts'], passWithNoTests: true },
});
