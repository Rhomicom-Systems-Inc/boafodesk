import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PDF_VIEW_MAX_BYTES } from '@boafodesk/contracts';
import { PathAccessService } from '@boafodesk/files/main';
import { readPdfAsset, readPdfSlice } from './pdf';

let root: string;
let project: string;
let access: PathAccessService;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'kd-pdf-')));
  project = join(root, 'project');
  mkdirSync(project);
  mkdirSync(join(root, 'secret'));
  mkdirSync(join(root, 'userData'));
  writeFileSync(join(project, 'doc.pdf'), '%PDF-1.7 0123456789');
  writeFileSync(join(project, 'notes.txt'), 'text');
  writeFileSync(join(root, 'secret', 'private.pdf'), '%PDF secret');
  symlinkSync(join(root, 'secret', 'private.pdf'), join(project, 'away.pdf'));
  symlinkSync(join(project, 'notes.txt'), join(project, 'fake.pdf'));
  access = new PathAccessService(join(root, 'userData'));
  access.addProject(project);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function text(data: Uint8Array): string {
  return new TextDecoder().decode(data);
}

describe('viewer:pdf:read', () => {
  it('reads a slice with the file size and time', async () => {
    const result = await readPdfSlice(
      { path: join(project, 'doc.pdf'), offset: 9, length: 4 },
      access,
    );
    if (!result.ok) throw new Error(result.reason);
    expect(text(result.data)).toBe('0123');
    expect(result.size).toBe(19);
    expect(result.mtimeMs).toBeGreaterThan(0);
  });

  it('returns a shorter slice at the end of the file and an empty one past it', async () => {
    const path = join(project, 'doc.pdf');
    const end = await readPdfSlice({ path, offset: 15, length: 100 }, access);
    if (!end.ok) throw new Error(end.reason);
    expect(text(end.data)).toBe('6789');
    const past = await readPdfSlice({ path, offset: 500, length: 10 }, access);
    if (!past.ok) throw new Error(past.reason);
    expect(past.data.byteLength).toBe(0);
  });

  it('refuses other types, missing files and files over the cap', async () => {
    const read = (name: string) =>
      readPdfSlice({ path: join(project, name), offset: 0, length: 10 }, access);
    expect(await read('notes.txt')).toEqual({ ok: false, reason: 'not-pdf' });
    expect(await read('fake.pdf')).toEqual({ ok: false, reason: 'not-pdf' });
    expect(await read('gone.pdf')).toEqual({ ok: false, reason: 'missing' });
    mkdirSync(join(project, 'folder.pdf'));
    expect(await read('folder.pdf')).toEqual({ ok: false, reason: 'missing' });
    writeFileSync(join(project, 'big.pdf'), '');
    truncateSync(join(project, 'big.pdf'), PDF_VIEW_MAX_BYTES + 1);
    expect(await read('big.pdf')).toEqual({ ok: false, reason: 'too-large' });
  });

  it('throws for a path not granted, as given or where it really is', async () => {
    const read = (path: string) => readPdfSlice({ path, offset: 0, length: 10 }, access);
    await expect(read(join(root, 'secret', 'private.pdf'))).rejects.toThrow(/not granted/);
    await expect(read(join(project, 'away.pdf'))).rejects.toThrow(/not granted/);
    await expect(read(`${project}/../secret/private.pdf`)).rejects.toThrow(/not granted/);
  });
});

describe('viewer:pdf:asset', () => {
  let assets: string;

  beforeEach(() => {
    assets = join(root, 'pdfjs');
    mkdirSync(join(assets, 'cmaps'), { recursive: true });
    mkdirSync(join(assets, 'standard_fonts'));
    mkdirSync(join(assets, 'wasm'));
    writeFileSync(join(assets, 'cmaps', 'UniJIS-UCS2-H.bcmap'), 'cmap');
    writeFileSync(join(assets, 'standard_fonts', 'FoxitSans.pfb'), 'font');
    writeFileSync(join(assets, 'wasm', 'openjpeg.wasm'), 'wasm');
    writeFileSync(join(assets, 'secret.txt'), 'not an asset');
  });

  it('reads each kind from its own folder', async () => {
    const cmap = await readPdfAsset(assets, { kind: 'cmap', name: 'UniJIS-UCS2-H.bcmap' });
    const font = await readPdfAsset(assets, { kind: 'font', name: 'FoxitSans.pfb' });
    const wasm = await readPdfAsset(assets, { kind: 'wasm', name: 'openjpeg.wasm' });
    expect(cmap && text(cmap.data)).toBe('cmap');
    expect(font && text(font.data)).toBe('font');
    expect(wasm && text(wasm.data)).toBe('wasm');
  });

  it('returns null for missing files, other folders and names that are not plain', async () => {
    expect(await readPdfAsset(assets, { kind: 'cmap', name: 'openjpeg.wasm' })).toBeNull();
    expect(await readPdfAsset(assets, { kind: 'wasm', name: 'quickjs-eval.wasm' })).toBeNull();
    for (const name of ['../secret.txt', 'a/../../secret.txt', '..', '.hidden', 'a\\b', '']) {
      expect(await readPdfAsset(assets, { kind: 'cmap', name }), name).toBeNull();
    }
  });
});
