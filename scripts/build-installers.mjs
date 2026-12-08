// Builds installers for one operating system and collects them into installers/.
// Usage: node scripts/build-installers.mjs mac|win|linux
//   mac    needs macOS (the .dmg tools only exist there).
//   win    works on any OS. The builds are unsigned.
//   linux  builds directly on Linux. Elsewhere it builds in Docker, because
//          node-pty has no prebuilt Linux binary to copy in.
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const target = process.argv[2];

function run(command, args) {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

if (target === 'mac' && process.platform !== 'darwin') {
  console.error('macOS installers can only be built on macOS.');
  process.exit(1);
}

if (target === 'linux' && process.platform !== 'linux') {
  run('bash', [join(root, 'scripts', 'linux-installers-docker.sh'), ...process.argv.slice(3)]);
  process.exit(0);
}

if (!['mac', 'win', 'linux'].includes(target)) {
  console.error('Usage: node scripts/build-installers.mjs mac|win|linux');
  process.exit(1);
}

run('pnpm', ['--filter', '@boafodesk/desktop', `package:${target}`, '--publish', 'never']);
run(process.execPath, [join(root, 'scripts', 'collect-installers.mjs')]);
