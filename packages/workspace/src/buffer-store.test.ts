import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BufferStore, collectBufferIds, isValidBufferId } from './buffer-store';

let dir: string;
let backups: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'kd-buffers-'));
  backups = join(dir, 'backups');
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const store = () =>
  new BufferStore({ backupDir: backups, delayMs: 60_000, onError: () => undefined });

describe('BufferStore', () => {
  it('stores, replaces and deletes buffers in memory', () => {
    const buffers = new BufferStore();
    expect(buffers.get('b')).toBeNull();
    buffers.set('b', 'one', true);
    buffers.set('b', 'two', false);
    expect(buffers.get('b')).toEqual({ text: 'two', dirty: false });
    expect(buffers.delete('b')).toBe(true);
    expect(buffers.size).toBe(0);
  });

  it('refuses buffer ids that could leave the backup folder', () => {
    const buffers = store();
    for (const id of ['../x', 'a/b', 'a\\b', '..', 'a.json', '', 'x'.repeat(129)]) {
      expect(isValidBufferId(id)).toBe(false);
      expect(() => buffers.set(id, 't', true)).toThrow('Invalid buffer id');
    }
    expect(isValidBufferId('0b4c7a7e-0f0e-4c4e-9d64-2a5f7d3c1b2a')).toBe(true);
  });

  it('writes backups on flush and restores them byte for byte', async () => {
    const text = 'line one\r\nline two\né\u{1f600}\0end';
    const first = store();
    first.set('buf-1', text, true);
    expect(existsSync(backups)).toBe(false);
    await first.flush();
    expect(readdirSync(backups)).toEqual(['buf-1.json']);

    const second = store();
    await second.load();
    expect(second.get('buf-1')).toEqual({ text, dirty: true });
  });

  it('deletes the backup with the buffer', async () => {
    const buffers = store();
    buffers.set('gone', 'x', true);
    await buffers.flush();
    buffers.delete('gone');
    await buffers.flush();
    expect(readdirSync(backups)).toEqual([]);
  });

  it('skips broken backups and files with bad names', async () => {
    mkdirSync(backups, { recursive: true });
    writeFileSync(join(backups, 'bad.json'), '{oops');
    writeFileSync(
      join(backups, 'other.json'),
      JSON.stringify({ version: 1, bufferId: 'x', text: '', dirty: true }),
    );
    writeFileSync(
      join(backups, 'a.b.json'),
      JSON.stringify({ version: 1, bufferId: 'a.b', text: '', dirty: true }),
    );
    writeFileSync(
      join(backups, 'ok.json'),
      JSON.stringify({ version: 1, bufferId: 'ok', text: 'fine', dirty: false }),
    );
    const buffers = store();
    await buffers.load();
    expect(buffers.size).toBe(1);
    expect(buffers.get('ok')).toEqual({ text: 'fine', dirty: false });
  });

  it('removes loaded backups that no tab refers to, but not new buffers', async () => {
    const first = store();
    first.set('kept', 'a', true);
    first.set('orphan', 'b', true);
    await first.flush();

    const second = store();
    await second.load();
    second.set('created-now', 'c', true);
    const removed = await second.removeUnreferenced(new Set(['kept']), Date.now() + 60_000);
    expect(removed).toEqual(['orphan']);
    expect(second.get('orphan')).toBeNull();
    expect(second.get('created-now')).not.toBeNull();
    await second.flush();
    expect(readdirSync(backups).sort()).toEqual(['created-now.json', 'kept.json']);
    expect(JSON.parse(readFileSync(join(backups, 'kept.json'), 'utf8'))).toMatchObject({
      text: 'a',
    });
  });
});

describe('BufferStore cleanup', () => {
  it('keeps unreferenced backups written after the session file', async () => {
    const first = store();
    first.set('old', 'a', true);
    first.set('recent', 'b', true);
    await first.flush();
    const sessionMtime = Date.now() - 60_000;
    // The old backup predates the session; the recent one does not.
    utimesSync(
      join(backups, 'old.json'),
      new Date(sessionMtime - 1000),
      new Date(sessionMtime - 1000),
    );

    const second = store();
    await second.load();
    const removed = await second.removeUnreferenced(new Set(), sessionMtime);
    expect(removed).toEqual(['old']);
    expect(second.get('recent')).toEqual({ text: 'b', dirty: true });
  });
});

describe('collectBufferIds', () => {
  it('finds bufferId values at any depth', () => {
    const ids = collectBufferIds([
      { bufferId: 'a' },
      { document: { bufferId: 'b', path: null } },
      { list: [{ bufferId: 'c' }], bufferId: 5 },
      null,
      'text',
    ]);
    expect([...ids].sort()).toEqual(['a', 'b', 'c']);
  });
});
