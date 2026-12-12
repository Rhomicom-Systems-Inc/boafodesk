import { readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { API_REQUEST_FILE_MAX_BYTES } from '@boafodesk/contracts';
import { describe, expect, it } from 'vitest';
import { Collections, readInFolder, slugFromName } from './collections';
import { tempDir, template } from './test-support';

const ID = '11111111-1111-4111-8111-111111111111';

const setup = async (): Promise<{ collections: Collections; folder: string; data: string }> => {
  const data = await tempDir();
  const folder = await tempDir();
  return { collections: new Collections(join(data, 'collections.json'), () => ID), folder, data };
};

describe('slugFromName', () => {
  it('makes safe, unique file names', () => {
    expect(slugFromName('Get Pets!', new Set())).toBe('get-pets');
    expect(slugFromName('Get Pets', new Set(['get-pets', 'get-pets-2']))).toBe('get-pets-3');
    expect(slugFromName('../../etc/passwd', new Set())).toBe('etc-passwd');
    expect(slugFromName('Café', new Set())).toBe('cafe');
    expect(slugFromName('***', new Set())).toBe('request');
    expect(slugFromName('CON', new Set())).toBe('con-request');
    expect(slugFromName('x'.repeat(200), new Set()).length).toBeLessThanOrEqual(80);
  });
});

describe('readInFolder', () => {
  it('refuses links leaving the folder and files over the cap', async () => {
    const folder = await tempDir();
    const outside = await tempDir();
    await writeFile(join(outside, 'secret.txt'), 'outside');
    await symlink(join(outside, 'secret.txt'), join(folder, 'link.request.json'));
    await writeFile(join(folder, 'inside.txt'), 'inside');
    await symlink(join(folder, 'inside.txt'), join(folder, 'ok.txt'));
    await writeFile(join(folder, 'big.txt'), 'x'.repeat(11));

    expect(await readInFolder(folder, 'link.request.json', 100)).toMatchObject({ kind: 'refused' });
    expect(await readInFolder(folder, 'ok.txt', 100)).toEqual({ kind: 'text', text: 'inside' });
    expect(await readInFolder(folder, 'big.txt', 10)).toMatchObject({ kind: 'refused' });
    expect(await readInFolder(folder, 'none.txt', 10)).toEqual({ kind: 'absent' });
  });
});

describe('Collections', () => {
  it('creates a collection only in an empty folder and remembers it', async () => {
    const { collections, folder, data } = await setup();
    await writeFile(join(folder, '.DS_Store'), '');
    const created = await collections.create(folder, 'Pets');
    expect(created).toMatchObject({ id: ID, name: 'Pets', available: true, requests: [] });
    expect(JSON.parse(await readFile(join(folder, 'boafodesk-collection.json'), 'utf8'))).toEqual({
      version: 1,
      id: ID,
      name: 'Pets',
    });
    await expect(collections.create(folder, 'Again')).rejects.toThrow('already holds');
    const other = await tempDir();
    await writeFile(join(other, 'notes.txt'), 'x');
    await expect(collections.create(other, 'X')).rejects.toThrow('empty folder');

    const reloaded = new Collections(join(data, 'collections.json'), () => ID);
    expect(await reloaded.list()).toEqual([
      { id: ID, name: 'Pets', path: folder, available: true },
    ]);
  });

  it('saves, lists, renames and deletes requests', async () => {
    const { collections, folder } = await setup();
    await collections.create(folder, 'Pets');
    const slug = await collections.saveRequest(ID, null, template({ name: 'List pets' }));
    expect(slug).toBe('list-pets');
    expect(await collections.saveRequest(ID, null, template({ name: 'List pets' }))).toBe(
      'list-pets-2',
    );
    expect(await collections.getRequest(ID, slug)).toMatchObject({ name: 'List pets' });

    const renamed = await collections.renameRequest(ID, slug, 'All pets');
    expect(renamed).toBe('all-pets');
    expect((await readdir(folder)).sort()).toEqual([
      'all-pets.request.json',
      'boafodesk-collection.json',
      'list-pets-2.request.json',
    ]);
    await collections.deleteRequest(ID, 'all-pets');
    const read = await collections.read(ID);
    expect(read.requests.map((entry) => entry.slug)).toEqual(['list-pets-2']);
  });

  it('skips bad request files with a reason', async () => {
    const { collections, folder } = await setup();
    await collections.create(folder, 'Pets');
    await writeFile(join(folder, 'Bad Name.request.json'), '{}');
    await writeFile(join(folder, 'broken.request.json'), '{');
    await writeFile(join(folder, 'old.request.json'), '{"version":2}');
    await writeFile(join(folder, 'huge.request.json'), 'x'.repeat(API_REQUEST_FILE_MAX_BYTES + 1));
    const outside = await tempDir();
    await writeFile(join(outside, 'x.json'), JSON.stringify(template()));
    await symlink(join(outside, 'x.json'), join(folder, 'linked.request.json'));

    const read = await collections.read(ID);
    expect(read.requests).toEqual([]);
    expect(read.skipped.map((entry) => entry.file).sort()).toEqual([
      'Bad Name.request.json',
      'broken.request.json',
      'huge.request.json',
      'linked.request.json',
      'old.request.json',
    ]);
  });

  it('opens an existing folder, renames and forgets it', async () => {
    const { collections, folder, data } = await setup();
    await collections.create(folder, 'Pets');
    const other = new Collections(join(data, 'other.json'), () => 'unused');
    await expect(other.open(await tempDir())).rejects.toThrow('has no');
    expect(await other.open(folder)).toMatchObject({ id: ID, name: 'Pets' });
    await other.rename(ID, 'Animals');
    expect(await collections.read(ID)).toMatchObject({ name: 'Animals' });
    await other.forget(ID);
    expect(await other.list()).toEqual([]);
  });

  it('shows a moved folder as unavailable', async () => {
    const { collections, folder } = await setup();
    await collections.create(folder, 'Pets');
    await writeFile(join(folder, 'boafodesk-collection.json'), '{}');
    expect(await collections.list()).toMatchObject([{ id: ID, available: false }]);
    await expect(collections.getRequest(ID, 'x')).rejects.toThrow('Open it again');
  });

  it('saves environments and reports the ones removed', async () => {
    const { collections, folder } = await setup();
    await collections.create(folder, 'Pets');
    expect(await collections.getEnvironments(ID)).toEqual({ version: 1, environments: [] });
    const env = (id: string) => ({ id, name: id, variables: [], secrets: [] });
    expect(
      await collections.saveEnvironments(ID, { version: 1, environments: [env('a'), env('b')] }),
    ).toEqual([]);
    expect(
      await collections.saveEnvironments(ID, { version: 1, environments: [env('b')] }),
    ).toEqual(['a']);
    await expect(
      collections.saveEnvironments(ID, { version: 1, environments: [env('b'), env('b')] }),
    ).rejects.toThrow('same id');
    expect((await collections.getEnvironments(ID)).environments).toHaveLength(1);
  });
});
