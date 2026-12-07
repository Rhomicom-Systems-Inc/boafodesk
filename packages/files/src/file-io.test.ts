import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import iconv from 'iconv-lite';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { writeFileAtomic } from './atomic-write';
import { readTextFile, statPath, writeTextFile } from './file-io';
import { EncodingLossError } from './text-codec';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'kd-io-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('writeFileAtomic', () => {
  it('creates a file and leaves no temporary file behind', async () => {
    const path = join(dir, 'a.txt');
    await writeFileAtomic(path, Buffer.from('one'));
    expect(readFileSync(path, 'utf8')).toBe('one');
    expect(readdirSync(dir)).toEqual(['a.txt']);
  });

  it('keeps the original file mode', async () => {
    const path = join(dir, 'run.sh');
    writeFileSync(path, 'old');
    chmodSync(path, 0o751);
    await writeFileAtomic(path, Buffer.from('new'));
    expect(statSync(path).mode & 0o777).toBe(0o751);
    expect(readFileSync(path, 'utf8')).toBe('new');
  });

  it('writes through a symlink instead of replacing it', async () => {
    const real = join(dir, 'real.txt');
    const link = join(dir, 'link.txt');
    writeFileSync(real, 'old');
    symlinkSync(real, link);
    await writeFileAtomic(link, Buffer.from('new'));
    expect(readFileSync(real, 'utf8')).toBe('new');
    expect(statSync(link).isFile()).toBe(true);
  });

  it('cleans up the temporary file when the rename fails', async () => {
    const target = join(dir, 'folder');
    await writeFileAtomic(join(dir, 'x'), Buffer.from('x'));
    // Renaming a file over a non-empty folder fails.
    const { mkdirSync } = await import('node:fs');
    mkdirSync(target);
    writeFileSync(join(target, 'inside'), 'i');
    await expect(writeFileAtomic(target, Buffer.from('y'))).rejects.toThrow();
    expect(readdirSync(dir).sort()).toEqual(['folder', 'x']);
  });
});

describe('readTextFile and writeTextFile', () => {
  it('reads with encoding details and the mtime', async () => {
    const path = join(dir, 'crlf.txt');
    writeFileSync(path, '﻿a\r\nb\r\n');
    const read = await readTextFile(path);
    expect(read).toMatchObject({ text: 'a\nb\n', encoding: 'utf-8', bom: true, eol: 'crlf' });
    expect(read.mtimeMs).toBe(statSync(path).mtimeMs);
    expect(read.size).toBe(statSync(path).size);
  });

  it('refuses folders', async () => {
    await expect(readTextFile(dir)).rejects.toThrow('Not a file');
  });

  it('writes back with the same BOM and line ends', async () => {
    const path = join(dir, 'crlf.txt');
    writeFileSync(path, '﻿a\r\n');
    const read = await readTextFile(path);
    const result = await writeTextFile({
      path,
      text: read.text + 'b\n',
      encoding: read.encoding,
      bom: read.bom,
      eol: read.eol,
      expectedMtimeMs: read.mtimeMs,
    });
    expect(result).toMatchObject({ ok: true, size: 9 });
    expect(readFileSync(path)).toEqual(Buffer.from('﻿a\r\nb\r\n'));
    if (result.ok) expect(result.mtimeMs).toBe(statSync(path).mtimeMs);
  });

  it('refuses when the file changed since it was read', async () => {
    const path = join(dir, 'a.txt');
    writeFileSync(path, 'a');
    const read = await readTextFile(path);
    const request = {
      path,
      text: 'mine',
      encoding: 'utf-8',
      bom: false,
      eol: 'lf' as const,
      expectedMtimeMs: read.mtimeMs - 5000,
    };
    expect(await writeTextFile(request)).toEqual({ ok: false, reason: 'changed-on-disk' });
    expect(readFileSync(path, 'utf8')).toBe('a');
    expect((await writeTextFile({ ...request, expectedMtimeMs: null })).ok).toBe(true);
  });

  it('refuses text the encoding cannot hold and leaves the file alone', async () => {
    const path = join(dir, 'latin.txt');
    const latin = iconv.encode('Le café est très bon. Déjà vu, à côté.\n'.repeat(20), 'latin1');
    writeFileSync(path, latin);
    const read = await readTextFile(path);
    expect(read.encoding).not.toBe('utf-8');
    await expect(
      writeTextFile({
        path,
        text: read.text + ' €5 😀',
        encoding: read.encoding,
        bom: read.bom,
        eol: read.eol,
        expectedMtimeMs: read.mtimeMs,
      }),
    ).rejects.toThrow(EncodingLossError);
    expect(readFileSync(path)).toEqual(latin);
    expect(readdirSync(dir)).toEqual(['latin.txt']);
  });

  it('refuses when the file was deleted since it was read', async () => {
    const path = join(dir, 'gone.txt');
    const result = await writeTextFile({
      path,
      text: 'x',
      encoding: 'utf-8',
      bom: false,
      eol: 'lf',
      expectedMtimeMs: 1,
    });
    expect(result).toEqual({ ok: false, reason: 'changed-on-disk' });
  });

  it('stats files and reports missing ones as null', async () => {
    writeFileSync(join(dir, 'a'), 'abc');
    expect(await statPath(join(dir, 'a'))).toMatchObject({
      size: 3,
      isFile: true,
      isDirectory: false,
    });
    expect(await statPath(join(dir, 'missing'))).toBeNull();
  });
});
