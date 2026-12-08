// Builds the app icons in apps/desktop/build/ from the logo artwork in docs/brand/.
// Run it on macOS after the artwork changes and commit the results:
//   node scripts/build-icons.mjs
// Needs Google Chrome (to draw the SVGs) and the macOS tools sips and iconutil.
// Sizes of 32 px and below use the simplified small logo, larger sizes the full logo.
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const brand = join(root, 'docs/brand');
const buildDir = join(root, 'apps/desktop/build');
const SMALL_MAX = 32;

function run(command, args) {
  const result = spawnSync(command, args, { encoding: 'utf8' });
  if (result.status !== 0) {
    throw new Error(`${command} failed: ${result.error?.message ?? result.stderr}`);
  }
}

// Draws an SVG at 1024 px on a transparent page. `inset` leaves a margin on every side,
// which macOS icons need: the tile fills 824 of 1024 px, as in Apple's icon grid.
function render(svg, out, inset, work) {
  const page = join(work, `${out}.html`);
  const box = 1024 - inset * 2;
  writeFileSync(
    page,
    `<!DOCTYPE html><html><body style="margin:0;background:transparent">` +
      `<img src="${pathToFileURL(join(brand, svg))}" ` +
      `style="position:absolute;left:${inset}px;top:${inset}px;width:${box}px;height:${box}px">` +
      `</body></html>`,
  );
  const png = join(work, `${out}.png`);
  run(CHROME, [
    '--headless=new',
    '--disable-gpu',
    '--hide-scrollbars',
    '--force-device-scale-factor=1',
    '--default-background-color=00000000',
    '--window-size=1024,1024',
    `--screenshot=${png}`,
    pathToFileURL(page).href,
  ]);
  return png;
}

function resize(source, size, out) {
  run('sips', ['-z', String(size), String(size), source, '--out', out]);
  return out;
}

// An ICO file that stores each size as PNG data, which Windows Vista and later read.
function writeIco(pngs, out) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(pngs.length, 4);
  const entries = [];
  const images = [];
  let offset = 6 + 16 * pngs.length;
  for (const { size, file } of pngs) {
    const data = readFileSync(file);
    const entry = Buffer.alloc(16);
    entry.writeUInt8(size >= 256 ? 0 : size, 0);
    entry.writeUInt8(size >= 256 ? 0 : size, 1);
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(data.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += data.length;
    entries.push(entry);
    images.push(data);
  }
  writeFileSync(out, Buffer.concat([header, ...entries, ...images]));
}

const work = mkdtempSync(join(tmpdir(), 'boafodesk-icons-'));
try {
  const full = render('boafodesk-logo.svg', 'full', 0, work);
  const small = render('boafodesk-logo-small.svg', 'small', 0, work);
  const macFull = render('boafodesk-logo.svg', 'mac-full', 100, work);
  const macSmall = render('boafodesk-logo-small.svg', 'mac-small', 100, work);
  const pick = (size, big, little) => (size <= SMALL_MAX ? little : big);

  // Linux: one PNG per size, named the way electron-builder expects.
  const linuxDir = join(buildDir, 'icons');
  rmSync(linuxDir, { recursive: true, force: true });
  mkdirSync(linuxDir, { recursive: true });
  for (const size of [16, 24, 32, 48, 64, 128, 256, 512, 1024]) {
    const out = join(linuxDir, `${size}x${size}.png`);
    if (size === 1024) copyFileSync(full, out);
    else resize(pick(size, full, small), size, out);
  }

  // Windows: one ICO with the sizes Explorer and the taskbar ask for.
  const icoSizes = [16, 24, 32, 48, 64, 128, 256].map((size) => ({
    size,
    file: resize(pick(size, full, small), size, join(work, `ico-${size}.png`)),
  }));
  writeIco(icoSizes, join(buildDir, 'icon.ico'));

  // macOS: an iconset with the margin Apple's grid asks for, packed by iconutil.
  const iconset = join(work, 'icon.iconset');
  mkdirSync(iconset);
  for (const size of [16, 32, 128, 256, 512]) {
    resize(pick(size, macFull, macSmall), size, join(iconset, `icon_${size}x${size}.png`));
    const double = size * 2;
    const doubleOut = join(iconset, `icon_${size}x${size}@2x.png`);
    if (double === 1024) copyFileSync(macFull, doubleOut);
    else resize(pick(double, macFull, macSmall), double, doubleOut);
  }
  run('iconutil', ['-c', 'icns', iconset, '-o', join(buildDir, 'icon.icns')]);
  console.log('build-icons: wrote apps/desktop/build/icon.icns, icon.ico and icons/');
} finally {
  rmSync(work, { recursive: true, force: true });
}
