import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createConfig } from '../../electron-builder';
import {
  PDFJS_ASSET_FOLDERS,
  copyPdfjsAssets,
  isPdfjsAssetExcluded,
  pdfjsPackageDir,
} from '../../electron.vite.config';

/** Every file below `dir`, as paths relative to it. */
function filesBelow(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1));
}

const scriptingFile = /quickjs|pdf\.sandbox/i;

describe('pdf.js in the packaged app', () => {
  let target: string | undefined;

  afterEach(() => {
    if (target) rmSync(target, { recursive: true, force: true });
    target = undefined;
  });

  it('leaves the pdfjs-dist package out of the app', () => {
    const files = createConfig({}).files;
    expect(files).toContain('!node_modules/pdfjs-dist/**');
  });

  it('copies the three data folders without the scripting engine', () => {
    target = mkdtempSync(join(tmpdir(), 'kd-pdfjs-'));
    copyPdfjsAssets(pdfjsPackageDir(), target);
    expect(readdirSync(target).sort()).toEqual([...PDFJS_ASSET_FOLDERS].sort());
    const copied = filesBelow(target);
    expect(copied).toContain(join('cmaps', 'UniJIS-UCS2-H.bcmap'));
    expect(copied).toContain(join('standard_fonts', 'FoxitFixed.pfb'));
    expect(copied).toContain(join('wasm', 'openjpeg.wasm'));
    expect(copied.filter((file) => scriptingFile.test(file))).toEqual([]);
    // The source does hold the engine, so the filter above is doing the work.
    const source = filesBelow(join(pdfjsPackageDir(), 'wasm'));
    expect(source.some((file) => isPdfjsAssetExcluded(file))).toBe(true);
  });

  it('puts no pdf.sandbox or QuickJS file in an existing build output', () => {
    const out = resolve(__dirname, '../../out');
    if (!existsSync(out)) return;
    expect(filesBelow(out).filter((file) => scriptingFile.test(file))).toEqual([]);
  });
});
