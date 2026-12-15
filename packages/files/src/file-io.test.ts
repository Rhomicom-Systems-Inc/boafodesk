import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import iconv from 'iconv-lite';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_OPEN_FILE_BYTES } from '@boafodesk/contracts';
import { writeFileAtomic } from './atomic-write';
import { readTextFile, statPath, writeTextFile } from './file-io';
import { EncodingLossError } from './text-codec';

let dir: string;

/** readTextFile for a file the test knows is text. */
async function readText(path: string) {
  const read = await readTextFile(path);
  if ('reason' in read) throw new Error('Expected text');
  return read;
}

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
    const read = await readText(path);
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
    const read = await readText(path);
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
    const read = await readText(path);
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
    const read = await readText(path);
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

describe('binary files', () => {
  it('says a file looks binary from a NUL byte in its first 8 KB', async () => {
    const early = join(dir, 'early.bin');
    writeFileSync(early, Buffer.concat([Buffer.from('text'), Buffer.from([0]), Buffer.from('x')]));
    const late = join(dir, 'late.txt');
    writeFileSync(late, Buffer.concat([Buffer.alloc(8 * 1024, 0x61), Buffer.from([0])]));
    const empty = join(dir, 'empty.txt');
    writeFileSync(empty, '');
    expect(await statPath(early)).toMatchObject({ isFile: true, looksBinary: true });
    expect(await statPath(late)).toMatchObject({ isFile: true, looksBinary: false });
    expect(await statPath(empty)).toMatchObject({ isFile: true, looksBinary: false });
    expect((await statPath(dir))?.looksBinary).toBeUndefined();
  });

  it('follows the text decoder for byte order marks', async () => {
    const utf16 = join(dir, 'utf16.txt');
    writeFileSync(utf16, Buffer.from('\ufeffhi', 'utf16le'));
    const utf8 = join(dir, 'utf8.bin');
    writeFileSync(utf8, Buffer.from([0xef, 0xbb, 0xbf, 0x61, 0x00]));
    // The NUL sits at byte 8194, inside the 8 KB that follow a UTF-8 mark.
    const shifted = join(dir, 'shifted.bin');
    writeFileSync(
      shifted,
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.alloc(8191, 0x61), Buffer.from([0])]),
    );
    expect((await statPath(utf16))?.looksBinary).toBe(false);
    expect((await statPath(utf8))?.looksBinary).toBe(true);
    expect((await statPath(shifted))?.looksBinary).toBe(true);
    expect('reason' in (await readTextFile(utf16))).toBe(false);
  });

  it('answers a read of a binary file with the binary reason, even over the text limit', async () => {
    const path = join(dir, 'image.txt');
    writeFileSync(path, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0]));
    const info = statSync(path);
    expect(await readTextFile(path)).toEqual({
      reason: 'binary',
      size: info.size,
      mtimeMs: info.mtimeMs,
    });
    const huge = join(dir, 'huge.bin');
    writeFileSync(huge, Buffer.from([0, 1, 2]));
    truncateSync(huge, MAX_OPEN_FILE_BYTES + 1);
    expect(await readTextFile(huge)).toMatchObject({ reason: 'binary' });
  });
});
