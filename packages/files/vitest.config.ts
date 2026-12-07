import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'files',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    environment: 'node',
    passWithNoTests: true,
  },
});
