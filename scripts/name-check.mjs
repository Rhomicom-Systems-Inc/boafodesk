// Fails when the app's former name appears in a tracked file outside the decision records,
// which keep it as history. The name is assembled here so this file does not match itself.
// Usage: node scripts/name-check.mjs
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const OLD_NAME = ['kente', 'desk'].join('');
const ALLOWED_PATHS = ['docs/decisions/'];

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pathspec = ['.', ...ALLOWED_PATHS.map((path) => `:(exclude)${path}`)];
const result = spawnSync('git', ['grep', '-n', '-i', '-I', OLD_NAME, '--', ...pathspec], {
  cwd: root,
  encoding: 'utf8',
});

// git grep exits 1 when nothing matches and 2 or more on an error.
if (result.status === 1) {
  console.log('name-check: the former name appears only in decision records.');
} else if (result.status === 0) {
  console.error(`name-check: the former name "${OLD_NAME}" still appears in:\n${result.stdout}`);
  process.exit(1);
} else {
  console.error(`name-check: git grep failed: ${result.error?.message ?? result.stderr}`);
  process.exit(2);
}
