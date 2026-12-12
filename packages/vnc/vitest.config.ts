import { defineProject } from 'vitest/config';

export default defineProject({
  test: { name: 'vnc', include: ['src/**/*.test.ts'], passWithNoTests: true },
});
