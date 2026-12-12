// Fails when a production dependency of apps/desktop has a license outside the allowed list.
// Usage: node scripts/license-check.mjs
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { init } from 'license-checker-rseidelsohn';

const ALLOWED = new Set(
  [
    'MIT',
    'ISC',
    'BSD-2-Clause',
    'BSD-3-Clause',
    'Apache-2.0',
    'MPL-2.0',
    '0BSD',
    'CC0-1.0',
    'Unlicense',
    'BlueOak-1.0.0',
    'Python-2.0',
    // The Python Software Foundation License alone, as argparse 3 (under js-yaml) declares it.
    'PSF-2.0',
    // Data only, never code.
    'CC-BY-4.0',
  ].map((id) => id.toLowerCase()),
);

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function tokenize(expression) {
  return expression.match(/\(|\)|[^\s()]+/g) ?? [];
}

// Evaluates an SPDX expression: OR passes if any side passes, AND needs every side to pass.
function isAllowed(expression) {
  const tokens = tokenize(expression);
  let position = 0;

  function parseOr() {
    let result = parseAnd();
    while (tokens[position]?.toUpperCase() === 'OR') {
      position += 1;
      const right = parseAnd();
      result = result || right;
    }
    return result;
  }

  function parseAnd() {
    let result = parseTerm();
    while (tokens[position]?.toUpperCase() === 'AND') {
      position += 1;
      const right = parseTerm();
      result = result && right;
    }
    return result;
  }

  function parseTerm() {
    const token = tokens[position];
    position += 1;
    if (token === undefined) return false;
    if (token === '(') {
      const inner = parseOr();
      if (tokens[position] === ')') position += 1;
      return inner;
    }
    // A trailing "*" means the checker guessed the license from a file, so it is not trusted.
    return ALLOWED.has(token.toLowerCase());
  }

  const result = parseOr();
  return result && position === tokens.length;
}

function licenseText(licenses) {
  if (Array.isArray(licenses)) return `(${licenses.join(' OR ')})`;
  return String(licenses ?? 'UNKNOWN');
}

// Packages whose package.json has no license field, checked by hand against
// the license file they ship. Keyed by exact name@version, so an upgrade has
// to be checked again.
const REVIEWED = new Map([['khroma@2.1.0', 'MIT']]);

function findOffenders(packages) {
  const offenders = [];
  for (const [id, info] of Object.entries(packages)) {
    if (info.private === true) continue;
    const license = REVIEWED.get(id) ?? licenseText(info.licenses);
    if (!isAllowed(license)) {
      const at = id.lastIndexOf('@');
      offenders.push({ name: id.slice(0, at), version: id.slice(at + 1), license });
    }
  }
  return offenders;
}

function run() {
  return new Promise((resolvePromise, reject) => {
    init(
      { start: resolve(root, 'apps/desktop'), production: true, excludePrivatePackages: true },
      (error, packages) => (error ? reject(error) : resolvePromise(packages)),
    );
  });
}

try {
  const packages = await run();
  const offenders = findOffenders(packages);
  const total = Object.keys(packages).length;
  if (offenders.length > 0) {
    console.error(
      `License check failed: ${offenders.length} of ${total} packages are not allowed.`,
    );
    for (const { name, version, license } of offenders) {
      console.error(`  ${name}@${version}  ${license}`);
    }
    process.exit(1);
  }
  console.log(`License check passed: ${total} production packages, all licenses allowed.`);
} catch (error) {
  console.error('License check could not run:', error instanceof Error ? error.message : error);
  process.exit(1);
}
