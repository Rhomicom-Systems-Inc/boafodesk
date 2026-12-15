import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  BINARY_SEARCH_PATTERN_MAX,
  BYTES_READ_MAX,
  invokeChannels,
  type BinarySearchEvent,
} from '@boafodesk/contracts';
import { PathAccessService } from '@boafodesk/files/main';
import { readBytes } from './bytes';
import { ByteSearches, SEARCHES_PER_WINDOW_MAX, patternBytes } from './bytes-search';

let root: string;
let project: string;
let access: PathAccessService;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'kd-bytes-')));
  project = join(root, 'project');
  mkdirSync(project);
  mkdirSync(join(root, 'secret'));
  mkdirSync(join(root, 'userData'));
  writeFileSync(join(project, 'data.bin'), Buffer.from('0123456789abcdef'));
  writeFileSync(join(root, 'secret', 'private.bin'), 'secret');
  symlinkSync(join(root, 'secret', 'private.bin'), join(project, 'away.bin'));
  access = new PathAccessService(join(root, 'userData'));
  access.addProject(project);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const canMakeFifo = process.platform !== 'win32';

function makeFifo(path: string): void {
  execFileSync('mkfifo', [path]);
}

describe('viewer:bytes:read', () => {
  it('reads a slice of any file with its size and time', async () => {
    const result = await readBytes(
      { path: join(project, 'data.bin'), offset: 4, length: 3 },
      access,
    );
    if (!result.ok) throw new Error(result.reason);
    expect(Buffer.from(result.data).toString()).toBe('456');
    expect(result.size).toBe(16);
    expect(result.mtimeMs).toBeGreaterThan(0);
  });

  it('returns a shorter slice at the end and an empty one past it', async () => {
    const path = join(project, 'data.bin');
    const end = await readBytes({ path, offset: 14, length: 100 }, access);
    if (!end.ok) throw new Error(end.reason);
    expect(Buffer.from(end.data).toString()).toBe('ef');
    const past = await readBytes({ path, offset: 1000, length: 10 }, access);
    if (!past.ok) throw new Error(past.reason);
    expect(past.data.byteLength).toBe(0);
    expect(past.size).toBe(16);
  });

  it('refuses a missing file, a directory and a named pipe without blocking', async () => {
    const read = (name: string) =>
      readBytes({ path: join(project, name), offset: 0, length: 10 }, access);
    expect(await read('gone.bin')).toEqual({ ok: false, reason: 'missing' });
    mkdirSync(join(project, 'folder'));
    expect(await read('folder')).toEqual({ ok: false, reason: 'not-file' });
    if (canMakeFifo) {
      makeFifo(join(project, 'pipe'));
      expect(await read('pipe')).toEqual({ ok: false, reason: 'not-file' });
    }
  });

  it('throws for a path not granted, as given or where a link leads', async () => {
    const read = (path: string) => readBytes({ path, offset: 0, length: 10 }, access);
    await expect(read(join(root, 'secret', 'private.bin'))).rejects.toThrow(/not granted/);
    await expect(read(join(project, 'away.bin'))).rejects.toThrow(/not granted/);
    await expect(read(`${project}/../secret/private.bin`)).rejects.toThrow(/not granted/);
  });

  it('has a request schema that refuses a negative offset and a length over 1 MB', () => {
    const schema = invokeChannels['viewer:bytes:read'].request;
    const path = join(project, 'data.bin');
    expect(schema.safeParse({ path, offset: 0, length: BYTES_READ_MAX }).success).toBe(true);
    expect(schema.safeParse({ path, offset: -1, length: 10 }).success).toBe(false);
    expect(schema.safeParse({ path, offset: 0, length: BYTES_READ_MAX + 1 }).success).toBe(false);
    expect(schema.safeParse({ path, offset: 0, length: 0 }).success).toBe(false);
    expect(schema.safeParse({ path, offset: 0.5, length: 10 }).success).toBe(false);
  });
});

describe('patternBytes', () => {
  it('encodes text in the asked encoding without a byte order mark', () => {
    const utf16 = patternBytes({ kind: 'text', text: 'Hi', encoding: 'utf-16le' });
    expect([...(utf16 ?? [])]).toEqual([0x48, 0, 0x69, 0]);
    const be = patternBytes({ kind: 'text', text: 'Hi', encoding: 'utf-16be' });
    expect([...(be ?? [])]).toEqual([0, 0x48, 0, 0x69]);
    const cyrillic = patternBytes({ kind: 'text', text: 'Я', encoding: 'windows-1251' });
    expect([...(cyrillic ?? [])]).toEqual([0xdf]);
  });

  it('refuses a text pattern over the limit once encoded', () => {
    const text = 'a'.repeat(BINARY_SEARCH_PATTERN_MAX / 2 + 1);
    expect(patternBytes({ kind: 'text', text, encoding: 'utf-8' })).not.toBeNull();
    expect(patternBytes({ kind: 'text', text, encoding: 'utf-16le' })).toBeNull();
  });
});

interface Sent {
  windowId: number;
  event: BinarySearchEvent;
}

function searchesFor(options: ConstructorParameters<typeof ByteSearches>[2] = {}) {
  const sent: Sent[] = [];
  const searches = new ByteSearches(
    () => access,
    (windowId, event) => sent.push({ windowId, event }),
    options,
  );
  const finished = (searchId: string) =>
    sent.find((item) => item.event.searchId === searchId && item.event.event.type !== 'progress');
  return { searches, sent, finished };
}

const ID_A = 'search-aaaaaaaa';
const ID_B = 'search-bbbbbbbb';

describe('ByteSearches', () => {
  const CHUNK = 1024 * 1024;

  /** A 3 MB file with `pattern` placed so it crosses the first 1 MB chunk edge. */
  function edgeFile(pattern: Buffer): string {
    const data = Buffer.alloc(3 * CHUNK, 0x2e);
    const at = CHUNK - Math.floor(pattern.length / 2);
    pattern.copy(data, at);
    const path = join(project, 'edge.bin');
    writeFileSync(path, data);
    return path;
  }

  it('finds hex bytes across a 1 MB chunk edge', async () => {
    const pattern = Buffer.from([0xde, 0xad, 0xbe, 0xef, 0x01, 0x02]);
    const path = edgeFile(pattern);
    const { searches, finished } = searchesFor();
    const start = await searches.start(1, {
      searchId: ID_A,
      tabId: 'tab',
      path,
      from: 0,
      pattern: { kind: 'hex', bytes: new Uint8Array(pattern) },
    });
    expect(start).toEqual({ ok: true });
    await expect.poll(() => finished(ID_A)).toBeDefined();
    expect(finished(ID_A)).toEqual({
      windowId: 1,
      event: { searchId: ID_A, event: { type: 'found', offset: CHUNK - 3 } },
    });
    expect(searches.size).toBe(0);
  });

  it('finds UTF-16 text across a chunk edge, and from a later offset finds nothing', async () => {
    const pattern = Buffer.from('needle', 'utf16le');
    const path = edgeFile(pattern);
    const { searches, finished } = searchesFor();
    await searches.start(1, {
      searchId: ID_A,
      tabId: 'tab',
      path,
      from: 0,
      pattern: { kind: 'text', text: 'needle', encoding: 'utf-16le' },
    });
    await expect.poll(() => finished(ID_A)).toBeDefined();
    expect(finished(ID_A)?.event.event).toEqual({ type: 'found', offset: CHUNK - 6 });
    await searches.start(1, {
      searchId: ID_B,
      tabId: 'tab',
      path,
      from: CHUNK,
      pattern: { kind: 'text', text: 'needle', encoding: 'utf-16le' },
    });
    await expect.poll(() => finished(ID_B)).toBeDefined();
    expect(finished(ID_B)?.event.event).toEqual({ type: 'found', offset: null });
  });

  it('sends progress, at most once per interval', async () => {
    const path = edgeFile(Buffer.from('zz'));
    let clock = 0;
    const { searches, sent, finished } = searchesFor({
      now: () => (clock += 300),
      chunkBytes: 64 * 1024,
    });
    await searches.start(2, {
      searchId: ID_A,
      tabId: 'tab',
      path,
      from: 0,
      pattern: { kind: 'hex', bytes: new Uint8Array([1, 2, 3]) },
    });
    await expect.poll(() => finished(ID_A)).toBeDefined();
    const progress = sent.filter((item) => item.event.event.type === 'progress');
    expect(progress.length).toBeGreaterThan(0);
    expect(progress.every((item) => item.windowId === 2)).toBe(true);
    expect(progress[0]?.event.event).toMatchObject({ size: 3 * CHUNK });
  });

  /** A yield that waits until the test lets it go, so a search can be held mid-file. */
  function heldTurns() {
    let release: (() => void) | null = null;
    let turns = 0;
    return {
      yieldTurn: () =>
        new Promise<void>((resolve) => {
          turns += 1;
          release = resolve;
        }),
      turns: () => turns,
      next: () => release?.(),
    };
  }

  it('cancels a search and reads no further', async () => {
    const path = edgeFile(Buffer.from('zz'));
    const held = heldTurns();
    const { searches, sent } = searchesFor({ yieldTurn: held.yieldTurn });
    await searches.start(1, {
      searchId: ID_A,
      tabId: 'tab',
      path,
      from: 0,
      pattern: { kind: 'hex', bytes: new Uint8Array([1, 2, 3]) },
    });
    await expect.poll(() => held.turns()).toBe(1);
    searches.cancel(9, ID_A);
    expect(searches.size).toBe(1);
    searches.cancel(1, ID_A);
    expect(searches.size).toBe(0);
    held.next();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(held.turns()).toBe(1);
    expect(sent.map((item) => item.event.event.type)).toEqual(['cancelled']);
  });

  it('cancels the earlier search of a tab when the tab starts another', async () => {
    const path = edgeFile(Buffer.from('zz'));
    const held = heldTurns();
    const { searches, sent } = searchesFor({ yieldTurn: held.yieldTurn });
    const request = {
      tabId: 'tab',
      path,
      from: 0,
      pattern: { kind: 'hex' as const, bytes: new Uint8Array([1, 2, 3]) },
    };
    await searches.start(1, { ...request, searchId: ID_A });
    // Another window's tab with the same id is a different tab.
    await searches.start(2, { ...request, searchId: 'search-cccccccc' });
    await searches.start(1, { ...request, searchId: ID_B });
    expect(sent).toEqual([
      { windowId: 1, event: { searchId: ID_A, event: { type: 'cancelled' } } },
    ]);
    expect(searches.size).toBe(2);
    await expect(searches.start(1, { ...request, searchId: ID_B })).rejects.toThrow(/in use/);
  });

  it('refuses more than SEARCHES_PER_WINDOW_MAX searches in one window', async () => {
    const path = edgeFile(Buffer.from('zz'));
    const held = heldTurns();
    const { searches } = searchesFor({ yieldTurn: held.yieldTurn });
    const request = {
      path,
      from: 0,
      pattern: { kind: 'hex' as const, bytes: new Uint8Array([1, 2, 3]) },
    };
    for (let i = 0; i < SEARCHES_PER_WINDOW_MAX; i++) {
      await searches.start(1, { ...request, tabId: `tab-${i}`, searchId: `search-${i}-aaaaaaaa` });
    }
    await expect(
      searches.start(1, { ...request, tabId: 'tab-x', searchId: 'search-x-aaaaaaaa' }),
    ).rejects.toThrow(/Too many/);
    // Another window has its own limit.
    await expect(
      searches.start(2, { ...request, tabId: 'tab-x', searchId: 'search-y-aaaaaaaa' }),
    ).resolves.toEqual({ ok: true });
    searches.cancelWindow(1);
    searches.cancelWindow(2);
  });

  it('cancels every search of a window when its page is gone', async () => {
    const path = edgeFile(Buffer.from('zz'));
    const held = heldTurns();
    const { searches, sent } = searchesFor({ yieldTurn: held.yieldTurn });
    const request = {
      path,
      from: 0,
      pattern: { kind: 'hex' as const, bytes: new Uint8Array([1, 2, 3]) },
    };
    await searches.start(1, { ...request, tabId: 'a', searchId: ID_A });
    await searches.start(1, { ...request, tabId: 'b', searchId: ID_B });
    await searches.start(2, { ...request, tabId: 'a', searchId: 'search-cccccccc' });
    searches.cancelWindow(1);
    expect(searches.size).toBe(1);
    expect(sent.map((item) => [item.windowId, item.event.event.type])).toEqual([
      [1, 'cancelled'],
      [1, 'cancelled'],
    ]);
  });

  it('has the read channel checks and refuses a pattern too long once encoded', async () => {
    const { searches } = searchesFor();
    const start = (path: string, text = 'x') =>
      searches.start(1, {
        searchId: ID_A,
        tabId: 'tab',
        path,
        from: 0,
        pattern: { kind: 'text', text, encoding: 'utf-16be' },
      });
    await expect(start(join(root, 'secret', 'private.bin'))).rejects.toThrow(/not granted/);
    await expect(start(join(project, 'away.bin'))).rejects.toThrow(/not granted/);
    expect(await start(join(project, 'gone.bin'))).toEqual({ ok: false, reason: 'missing' });
    expect(await start(project)).toEqual({ ok: false, reason: 'not-file' });
    if (canMakeFifo) {
      makeFifo(join(project, 'pipe'));
      expect(await start(join(project, 'pipe'))).toEqual({ ok: false, reason: 'not-file' });
    }
    const long = 'y'.repeat(600);
    expect(await start(join(project, 'data.bin'), long)).toEqual({
      ok: false,
      reason: 'pattern-too-long',
    });
    expect(searches.size).toBe(0);
  });

  it('has a start schema that refuses a negative offset', () => {
    const schema = invokeChannels['viewer:bytes:search:start'].request;
    const base = {
      searchId: ID_A,
      tabId: 'tab',
      path: join(project, 'data.bin'),
      pattern: { kind: 'hex', bytes: new Uint8Array([1]) },
    };
    expect(schema.safeParse({ ...base, from: 0 }).success).toBe(true);
    expect(schema.safeParse({ ...base, from: -1 }).success).toBe(false);
  });
});
