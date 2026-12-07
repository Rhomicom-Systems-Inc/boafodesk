import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DebouncedWriter, writeFileAtomic } from './atomic-file';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'kd-atomic-'));
});
afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

describe('writeFileAtomic', () => {
  it('replaces the file and leaves no temporary file behind', async () => {
    const file = join(dir, 'nested', 'state.json');
    await writeFileAtomic(file, 'one');
    await writeFileAtomic(file, 'two');
    expect(readFileSync(file, 'utf8')).toBe('two');
    expect(readdirSync(join(dir, 'nested'))).toEqual(['state.json']);
  });

  it('keeps the old content and cleans up when the rename fails', async () => {
    const target = join(dir, 'target');
    // A non-empty folder cannot be replaced by a file, so the rename fails.
    await writeFileAtomic(join(target, 'inner'), 'x');
    await expect(writeFileAtomic(target, 'new')).rejects.toThrow();
    expect(readdirSync(dir)).toEqual(['target']);
    expect(readFileSync(join(target, 'inner'), 'utf8')).toBe('x');
  });
});

describe('DebouncedWriter', () => {
  it('writes once per delay however often it is scheduled', async () => {
    vi.useFakeTimers();
    const write = vi.fn(async () => undefined);
    const writer = new DebouncedWriter(1000, write, () => undefined);
    writer.schedule();
    await vi.advanceTimersByTimeAsync(600);
    writer.schedule();
    expect(write).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(400);
    expect(write).toHaveBeenCalledTimes(1);
    writer.schedule();
    await vi.advanceTimersByTimeAsync(1000);
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('flush writes a scheduled change at once and does nothing otherwise', async () => {
    const write = vi.fn(async () => undefined);
    const writer = new DebouncedWriter(60_000, write, () => undefined);
    await writer.flush();
    expect(write).not.toHaveBeenCalled();
    writer.schedule();
    await writer.flush();
    expect(write).toHaveBeenCalledTimes(1);
    expect(writer.pending).toBe(false);
  });

  it('reports errors and keeps working', async () => {
    const errors: unknown[] = [];
    let fail = true;
    const file = join(dir, 'f');
    const writer = new DebouncedWriter(
      0,
      async () => {
        if (fail) throw new Error('disk full');
        writeFileSync(file, 'ok');
      },
      (error) => errors.push(error),
    );
    writer.schedule();
    await writer.flush();
    fail = false;
    writer.schedule();
    await writer.flush();
    expect(errors).toHaveLength(1);
    expect(readFileSync(file, 'utf8')).toBe('ok');
  });
});
