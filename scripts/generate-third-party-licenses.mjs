// Stages LICENSE, NOTICE, and generated THIRD-PARTY-LICENSES.txt for electron-builder.
// Usage: node scripts/generate-third-party-licenses.mjs [--out <dir>]
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectProductionLicenses, licenseText, REVIEWED } from './production-licenses.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LICENSE_FILE_PATTERN = /^(licen[cs]e|copying|notice)/i;

function parseOutDir(argv) {
  const index = argv.indexOf('--out');
  if (index === -1) return resolve(root, 'apps/desktop/out/licenses');
  const value = argv[index + 1];
  if (!value) throw new Error('Missing directory argument after --out');
  return resolve(value);
}

function findLicenseFile(info) {
  if (typeof info.licenseFile === 'string' && existsSync(info.licenseFile)) {
    if (LICENSE_FILE_PATTERN.test(basename(info.licenseFile))) {
      return info.licenseFile;
    }
  }
  if (typeof info.path === 'string' && existsSync(info.path)) {
    const entries = readdirSync(info.path)
      .filter((entry) => LICENSE_FILE_PATTERN.test(entry))
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    if (entries.length > 0) return join(info.path, entries[0]);
  }
  return undefined;
}

function formatEntry(id, info) {
  const license = REVIEWED.get(id) ?? licenseText(info.licenses);
  const lines = [
    '================================================================================',
    id,
    `License: ${license}`,
  ];
  if (typeof info.publisher === 'string' && info.publisher.trim().length > 0) {
    lines.push(`Publisher: ${info.publisher.trim()}`);
  }
  if (typeof info.repository === 'string' && info.repository.trim().length > 0) {
    lines.push(`Repository: ${info.repository.trim()}`);
  }
  const licenseFile = findLicenseFile(info);
  if (licenseFile) {
    const text = readFileSync(licenseFile, 'utf8').replace(/\r\n/g, '\n').trimEnd();
    if (text.length > 0) {
      lines.push('', text);
    }
  }
  return lines.join('\n');
}

function buildDocument(packages) {
  const ids = Object.entries(packages)
    .filter(([, info]) => info.private !== true)
    .map(([id]) => id)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const header = [
    'Boafodesk Third-Party Software Licenses',
    '',
    'This file lists the open-source production packages bundled with Boafodesk.',
    'Electron and Chromium ship their own license notices separately in the',
    'application bundle (LICENSE.electron.txt / LICENSES.chromium.html).',
    '',
    `Total packages: ${ids.length}`,
  ].join('\n');

  const body = ids.map((id) => formatEntry(id, packages[id]));
  return `${[header, ...body].join('\n\n')}\n`;
}

try {
  const outDir = parseOutDir(process.argv.slice(2));
  const packages = await collectProductionLicenses(root);
  const content = buildDocument(packages);
  mkdirSync(outDir, { recursive: true });
  copyFileSync(resolve(root, 'LICENSE'), join(outDir, 'LICENSE'));
  copyFileSync(resolve(root, 'NOTICE'), join(outDir, 'NOTICE'));
  writeFileSync(join(outDir, 'THIRD-PARTY-LICENSES.txt'), content, 'utf8');
  const count = Object.values(packages).filter((info) => info.private !== true).length;
  console.log(`Generated third-party licenses for ${count} packages in ${outDir}`);
} catch (error) {
  console.error(
    'Failed to generate third-party licenses:',
    error instanceof Error ? error.message : error,
  );
  process.exit(1);
}
