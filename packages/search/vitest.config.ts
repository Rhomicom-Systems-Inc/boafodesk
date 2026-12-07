import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'search',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    environment: 'node',
    passWithNoTests: true,
  },
});
