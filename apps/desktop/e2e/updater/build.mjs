// Packages the already built app (pnpm build) as one version for the updater spike.
// Usage, from apps/desktop: node e2e/updater/build.mjs <version> [port]
// Output: release/updater-spike/<version>/
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [version, port = process.env.KD_UPDATER_PORT ?? '8765'] = process.argv.slice(2);
if (!version || !/^\d+\.\d+\.\d+$/.test(version)) {
  console.error('Usage: node e2e/updater/build.mjs <version> [port]');
  process.exit(2);
}
if (!/^\d+$/.test(port)) {
  console.error(`Invalid port: ${port}`);
  process.exit(2);
}

const here = dirname(fileURLToPath(import.meta.url));
const desktopDir = join(here, '..', '..');
const targets = {
  darwin: ['--mac', 'zip'],
  win32: ['--win', 'nsis'],
  linux: ['--linux', 'AppImage'],
};
const target = targets[process.platform];
if (!target) {
  console.error(`Unsupported platform: ${process.platform}`);
  process.exit(2);
}

const args = [
  'exec',
  'electron-builder',
  '--config',
  join(here, 'electron-builder.updater.yml'),
  ...target,
  `--${process.arch}`,
  '--publish',
  'never',
  `-c.extraMetadata.version=${version}`,
  `-c.publish.url=http://127.0.0.1:${port}/`,
];
console.log(`pnpm ${args.join(' ')}`);
const result = spawnSync('pnpm', args, {
  cwd: desktopDir,
  stdio: 'inherit',
  shell: process.platform === 'win32',
});
if (result.error) {
  console.error(result.error);
  process.exit(1);
}
process.exit(result.status ?? 1);
