// Fixes up native dependencies after `pnpm install`.
// 1. node-pty's prebuilt spawn-helper can lose its execute bit when extracted,
//    which makes every spawn on macOS fail with "posix_spawnp failed".
// 2. Electron's own postinstall is sometimes skipped when pnpm restores the
//    package from its cache, leaving no Electron binary.
import { chmodSync, existsSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { execFileSync } from 'node:child_process';

const require = createRequire(import.meta.url);

function fixSpawnHelper() {
  const ptyRoot = dirname(require.resolve('node-pty/package.json'));
  const prebuilds = join(ptyRoot, 'prebuilds');
  if (!existsSync(prebuilds)) return;
  for (const dir of readdirSync(prebuilds)) {
    const helper = join(prebuilds, dir, 'spawn-helper');
    if (existsSync(helper)) chmodSync(helper, 0o755);
  }
  const built = join(ptyRoot, 'build', 'Release', 'spawn-helper');
  if (existsSync(built)) chmodSync(built, 0o755);
}

function ensureElectronBinary() {
  const electronRoot = dirname(require.resolve('electron/package.json'));
  if (existsSync(join(electronRoot, 'path.txt'))) return;
  execFileSync(process.execPath, [join(electronRoot, 'install.js')], { stdio: 'inherit' });
}

fixSpawnHelper();
ensureElectronBinary();
