// Copies the installers electron-builder wrote to apps/desktop/release into
// installers/<version>/<os>/ at the repository root, and writes a SHA256SUMS
// file per version. The installers folder is gitignored: it holds local builds
// to install or hand to testers, never anything that is committed.
// Usage: node scripts/collect-installers.mjs
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const releaseDir = join(root, 'apps', 'desktop', 'release');
const { version } = JSON.parse(readFileSync(join(root, 'apps', 'desktop', 'package.json'), 'utf8'));
const target = join(root, 'installers', `v${version}`);

// Files a user can open to install or run the app, by operating system.
const KINDS = [
  { os: 'macos', pattern: /-mac-.*\.(dmg|zip)$/ },
  { os: 'windows', pattern: /-win-.*\.exe$/ },
  { os: 'linux', pattern: /-linux-.*\.(AppImage|deb|rpm)$/ },
];

if (!existsSync(releaseDir)) {
  console.error(
    `No build output in ${relative(root, releaseDir)}. Run one of the package scripts first.`,
  );
  process.exit(1);
}

const copied = [];
for (const name of readdirSync(releaseDir)) {
  if (!name.includes(`-${version}-`)) continue;
  const kind = KINDS.find((k) => k.pattern.test(name));
  if (!kind) continue;
  const dir = join(target, kind.os);
  mkdirSync(dir, { recursive: true });
  copyFileSync(join(releaseDir, name), join(dir, name));
  copied.push(join(kind.os, name));
}

if (copied.length === 0) {
  console.error(`No installers for version ${version} in ${relative(root, releaseDir)}.`);
  process.exit(1);
}

// Checksums cover every installer in the version folder, including ones copied by earlier runs.
const lines = [];
for (const { os } of KINDS) {
  const dir = join(target, os);
  if (!existsSync(dir)) continue;
  for (const name of readdirSync(dir).sort()) {
    const hash = createHash('sha256')
      .update(readFileSync(join(dir, name)))
      .digest('hex');
    lines.push(`${hash}  ${os}/${name}`);
  }
}
writeFileSync(join(target, 'SHA256SUMS'), `${lines.join('\n')}\n`);

for (const file of copied) console.log(`installers/v${version}/${file}`);
console.log(`installers/v${version}/SHA256SUMS`);
