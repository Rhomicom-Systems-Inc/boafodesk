import { mkdtemp, readFile, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SecretStore } from '@boafodesk/contracts';
import { RestoreStore } from './restore-store';

/** Prefixes the data instead of encrypting it, enough to prove it goes through seal. */
function fakeSecrets(state: { available: boolean }): SecretStore {
  return {
    available: () => state.available,
    get: () => Promise.resolve(null),
    set: () => Promise.resolve(),
    delete: () => Promise.resolve(),
    deletePrefix: () => Promise.resolve(),
    seal(data) {
      if (!state.available) throw new Error('locked');
      return Buffer.from('SEALED:' + data);
    },
    unseal(data) {
      const text = Buffer.from(data).toString();
      if (!text.startsWith('SEALED:')) throw new Error('not sealed here');
      return text.slice('SEALED:'.length);
    },
  };
}

describe('RestoreStore', () => {
  let dir: string;
  let state: { available: boolean };
  let store: RestoreStore;
  const id = '0b0b4f7e-1111-4222-8333-444455556666';

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'boafodesk-restore-'));
    state = { available: true };
    store = new RestoreStore(join(dir, 'terminals'), () => fakeSecrets(state));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('saves sealed data and hands it back once', async () => {
    expect(await store.save(id, { cwd: '/home/me', scrollback: 'secret output\r\n' })).toBe(true);
    const raw = await readFile(join(dir, 'terminals', `${id}.bin`), 'utf8');
    expect(raw.startsWith('SEALED:')).toBe(true);
    expect(await store.take(id)).toEqual({ cwd: '/home/me', scrollback: 'secret output\r\n' });
    expect(await store.take(id)).toBeNull();
    expect(await readdir(join(dir, 'terminals'))).toEqual([]);
  });

  it('overwrites an earlier save and leaves no temporary file', async () => {
    await store.save(id, { cwd: '/a', scrollback: 'one' });
    await store.save(id, { cwd: '/b', scrollback: 'two' });
    expect(await readdir(join(dir, 'terminals'))).toEqual([`${id}.bin`]);
    expect(await store.take(id)).toEqual({ cwd: '/b', scrollback: 'two' });
  });

  it('writes nothing while the secret store is unavailable', async () => {
    state.available = false;
    expect(await store.save(id, { cwd: '/a', scrollback: 'x' })).toBe(false);
    await expect(readdir(join(dir, 'terminals'))).rejects.toThrow();
  });

  it('writes nothing without a secret store', async () => {
    const none = new RestoreStore(join(dir, 'terminals'), () => null);
    expect(await none.save(id, { cwd: '/a', scrollback: 'x' })).toBe(false);
  });

  it('keeps the file while the store is unavailable, so a later unlock can read it', async () => {
    await store.save(id, { cwd: '/a', scrollback: 'x' });
    state.available = false;
    expect(await store.take(id)).toBeNull();
    state.available = true;
    expect(await store.take(id)).toEqual({ cwd: '/a', scrollback: 'x' });
  });

  it('deletes a file it cannot open or understand', async () => {
    await store.save(id, { cwd: '/a', scrollback: 'x' });
    await writeFile(join(dir, 'terminals', `${id}.bin`), 'garbage');
    expect(await store.take(id)).toBeNull();
    expect(await readdir(join(dir, 'terminals'))).toEqual([]);
    await writeFile(join(dir, 'terminals', `${id}.bin`), 'SEALED:{"v":2}');
    expect(await store.take(id)).toBeNull();
    expect(await readdir(join(dir, 'terminals'))).toEqual([]);
  });

  it('removes a saved terminal and ignores a missing one', async () => {
    await store.save(id, { cwd: '/a', scrollback: 'x' });
    await store.remove(id);
    await store.remove(id);
    expect(await store.take(id)).toBeNull();
  });

  it('refuses ids that are not plain file names', async () => {
    await expect(store.save('../evil', { cwd: '', scrollback: '' })).rejects.toThrow();
    expect(await store.take('../evil')).toBeNull();
    await expect(store.remove('../evil')).resolves.toBeUndefined();
  });

  it('purges old files and leftover temporary files only', async () => {
    const other = '11111111-2222-4333-8444-555566667777';
    await store.save(id, { cwd: '/a', scrollback: 'x' });
    await store.save(other, { cwd: '/b', scrollback: 'y' });
    await writeFile(join(dir, 'terminals', 'notes.txt'), 'keep');
    const old = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    await utimes(join(dir, 'terminals', `${id}.bin`), old, old);
    expect(await store.purgeOlderThan(30 * 24 * 60 * 60 * 1000)).toBe(1);
    expect((await readdir(join(dir, 'terminals'))).sort()).toEqual([`${other}.bin`, 'notes.txt']);
  });

  it('purges nothing when the folder does not exist', async () => {
    expect(await store.purgeOlderThan(1000)).toBe(0);
  });
});
