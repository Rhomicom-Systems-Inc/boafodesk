import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_ASSET_BYTES, numberedName, sanitizeAssetName, writeAsset } from './assets';

describe('sanitizeAssetName', () => {
  it('keeps a plain image name', () => {
    expect(sanitizeAssetName('photo.png')).toBe('photo.png');
  });

  it('drops folder parts and leading dots', () => {
    expect(sanitizeAssetName('../../etc/shot.PNG')).toBe('shot.png');
    expect(sanitizeAssetName('C:\\Users\\me\\..pic.jpg')).toBe('pic.jpg');
    expect(sanitizeAssetName('.hidden.gif')).toBe('hidden.gif');
  });

  it('replaces characters outside the safe set', () => {
    expect(sanitizeAssetName('My Screen shot (2).jpeg')).toBe('My-Screen-shot-2.jpeg');
    expect(sanitizeAssetName('été<>:"|?*.webp')).toBe('t.webp');
  });

  it('names an empty stem "image" and avoids reserved names', () => {
    expect(sanitizeAssetName('-.png')).toBe('image.png');
    expect(sanitizeAssetName('***.svg')).toBe('image.svg');
    expect(sanitizeAssetName('con.bmp')).toBe('image-con.bmp');
  });

  it('limits the length', () => {
    expect(sanitizeAssetName(`${'a'.repeat(300)}.avif`)).toBe(`${'a'.repeat(80)}.avif`);
  });

  it('refuses names without an image extension', () => {
    expect(() => sanitizeAssetName('script.html')).toThrow();
    expect(() => sanitizeAssetName('png')).toThrow();
    expect(() => sanitizeAssetName('.png')).toThrow();
    expect(() => sanitizeAssetName('image.png.exe')).toThrow();
  });
});

describe('numberedName', () => {
  it('adds a counter before the extension', () => {
    expect(numberedName('a.png', 0)).toBe('a.png');
    expect(numberedName('a.png', 2)).toBe('a-2.png');
  });
});

describe('writeAsset', () => {
  let dir: string;
  const allowAll = () => true;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'kd-assets-'));
    writeFileSync(join(dir, 'n.md'), '');
    writeFileSync(join(dir, 'notes.md'), '');
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('writes into the assets folder and picks a free name', async () => {
    const doc = join(dir, 'notes.md');
    const first = await writeAsset(doc, 'shot.png', new Uint8Array([1, 2]), allowAll);
    const second = await writeAsset(doc, 'shot.png', new Uint8Array([3]), allowAll);
    expect(first.relativePath).toBe('assets/shot.png');
    expect(second.relativePath).toBe('assets/shot-1.png');
    expect([...readFileSync(join(dir, 'assets', 'shot.png'))]).toEqual([1, 2]);
    expect(second.absolutePath).toBe(join(dir, 'assets', 'shot-1.png'));
  });

  it('refuses a symlinked assets folder', async () => {
    mkdirSync(join(dir, 'elsewhere'));
    symlinkSync(join(dir, 'elsewhere'), join(dir, 'assets'));
    await expect(
      writeAsset(join(dir, 'n.md'), 'a.png', new Uint8Array([1]), allowAll),
    ).rejects.toThrow();
    expect(lstatSync(join(dir, 'assets')).isSymbolicLink()).toBe(true);
  });

  it('refuses data over the size limit', async () => {
    const big = new Uint8Array(MAX_ASSET_BYTES + 1);
    await expect(writeAsset(join(dir, 'n.md'), 'a.png', big, allowAll)).rejects.toThrow(
      /too large/,
    );
  });

  it('never overwrites an existing file', async () => {
    mkdirSync(join(dir, 'assets'));
    writeFileSync(join(dir, 'assets', 'a.png'), 'old');
    await writeAsset(join(dir, 'n.md'), 'a.png', new Uint8Array([1]), allowAll);
    expect(readFileSync(join(dir, 'assets', 'a.png'), 'utf8')).toBe('old');
  });

  it('refuses a document that is a folder or missing, before creating anything', async () => {
    mkdirSync(join(dir, 'project'));
    const data = new Uint8Array([1]);
    await expect(writeAsset(join(dir, 'project'), 'a.png', data, allowAll)).rejects.toThrow(
      /next to a file/,
    );
    await expect(writeAsset(join(dir, 'missing.md'), 'a.png', data, allowAll)).rejects.toThrow();
    expect(() => lstatSync(join(dir, 'assets'))).toThrow();
  });

  it('checks the document before creating the assets folder', async () => {
    const isAllowed = vi.fn(() => false);
    await expect(
      writeAsset(join(dir, 'n.md'), 'a.png', new Uint8Array([1]), isAllowed),
    ).rejects.toThrow(/outside the allowed files/);
    expect(isAllowed).toHaveBeenCalledWith(join(dir, 'n.md'));
    expect(() => lstatSync(join(dir, 'assets'))).toThrow();
  });

  it('writes next to a file granted on its own, without its folder', async () => {
    const onlyTheFile = (path: string) => path === join(dir, 'n.md');
    const written = await writeAsset(join(dir, 'n.md'), 'a.png', new Uint8Array([1]), onlyTheFile);
    expect(written.relativePath).toBe('assets/a.png');
  });
});
