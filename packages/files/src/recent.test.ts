import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PathAccess } from '@boafodesk/contracts';
import { RecentFilesStore } from './recent';

let userData: string;
let granted: string[];
let access: PathAccess;
let missing: Set<string>;
let counter: number;

function store(): RecentFilesStore {
  return new RecentFilesStore(userData, access, {
    platform: 'linux',
    isFile: async (path) => !missing.has(path),
    newId: () => `id-${++counter}`,
  });
}

beforeEach(() => {
  userData = mkdtempSync(join(tmpdir(), 'kd-recent-'));
  granted = [];
  access = {
    isAllowed: () => false,
    grant: (path) => granted.push(path),
    projectFolders: () => [],
  };
  missing = new Set();
  counter = 0;
});

afterEach(() => {
  rmSync(userData, { recursive: true, force: true });
});

describe('RecentFilesStore', () => {
  it('adds only files the user picked, newest first', () => {
    const recent = store();
    recent.opened('/docs/a.md');
    expect(recent.list()).toEqual([]);
    recent.markPicked('/docs/a.md');
    recent.markPicked('/docs/b.txt');
    recent.opened('/docs/a.md');
    recent.opened('/docs/b.txt');
    expect(recent.list().map((file) => file.name)).toEqual(['b.txt', 'a.md']);
  });

  it('moves a file opened again to the top and keeps its id', () => {
    const recent = store();
    recent.markPicked('/a.md');
    recent.markPicked('/b.md');
    recent.opened('/a.md');
    recent.opened('/b.md');
    const id = recent.list()[1]?.id;
    recent.opened('/a.md');
    expect(recent.list().map((file) => file.path)).toEqual(['/a.md', '/b.md']);
    expect(recent.list()[0]?.id).toBe(id);
  });

  it('keeps at most 15 files', () => {
    const recent = store();
    for (let i = 0; i < 20; i++) {
      recent.markPicked(`/f${i}.txt`);
      recent.opened(`/f${i}.txt`);
    }
    expect(recent.list()).toHaveLength(15);
    expect(recent.list()[0]?.path).toBe('/f19.txt');
  });

  it('survives a restart, but picks do not', () => {
    const first = store();
    first.markPicked('/a.md');
    first.opened('/a.md');
    const second = store();
    expect(second.list().map((file) => file.path)).toEqual(['/a.md']);
    second.opened('/b.md');
    expect(second.list()).toHaveLength(1);
  });

  it('opens an entry by id, granting it and accepting the next report', async () => {
    const first = store();
    first.markPicked('/a.md');
    first.opened('/a.md');
    const second = store();
    const id = second.list()[0]?.id ?? '';
    await expect(second.open(id)).resolves.toBe('/a.md');
    expect(granted).toEqual(['/a.md']);
    await expect(second.open('unknown')).resolves.toBeNull();
  });

  it('drops a file that has gone', async () => {
    const recent = store();
    recent.markPicked('/gone.md');
    recent.opened('/gone.md');
    missing.add('/gone.md');
    const listener = vi.fn();
    recent.onChange(listener);
    await expect(recent.open(recent.list()[0]?.id ?? '')).resolves.toBeNull();
    expect(recent.list()).toEqual([]);
    expect(listener).toHaveBeenCalledOnce();
  });

  it('clears, and turning the list off clears it too', () => {
    const recent = store();
    recent.markPicked('/a.md');
    recent.opened('/a.md');
    recent.clear();
    expect(recent.list()).toEqual([]);
    recent.opened('/a.md');
    recent.setEnabled(false);
    expect(recent.list()).toEqual([]);
    recent.opened('/a.md');
    recent.setEnabled(true);
    expect(recent.list()).toEqual([]);
    expect(JSON.parse(readFileSync(join(userData, 'recent-files.json'), 'utf8'))).toEqual({
      version: 1,
      files: [],
    });
  });

  it('notes a file the OS opened as a pick and grants it', () => {
    const recent = store();
    recent.notePicked('/from-os.txt');
    recent.opened('/from-os.txt');
    expect(granted).toEqual(['/from-os.txt']);
    expect(recent.list()).toHaveLength(1);
  });

  it('refuses a damaged file', () => {
    writeFileSync(join(userData, 'recent-files.json'), '{"version":9}');
    expect(() => store()).toThrow(/Unexpected content/);
  });
});
