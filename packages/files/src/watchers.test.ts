import {
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FileWatchers, type FileChange, type WatcherFactory } from './watchers';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'kd-watch-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** A watcher factory whose events the test fires by hand. */
function fakeFactory() {
  const fire = new Map<string, () => void>();
  const closed: string[] = [];
  const factory: WatcherFactory = (path, onEvent) => {
    fire.set(path, onEvent);
    return {
      close: async () => {
        closed.push(path);
      },
    };
  };
  return { factory, fire, closed };
}

function waitFor(check: () => boolean, timeoutMs = 3000): Promise<void> {
  return vi.waitFor(
    () => {
      if (!check()) throw new Error('not yet');
    },
    { timeout: timeoutMs, interval: 20 },
  );
}

describe('FileWatchers', () => {
  it('shares one watcher per path and counts watches per window', async () => {
    const { factory, closed } = fakeFactory();
    const watchers = new FileWatchers(() => undefined, factory, 10);
    const path = join(dir, 'a.txt');
    watchers.watch(1, path);
    watchers.watch(1, path);
    watchers.watch(2, path);
    watchers.unwatch(1, path);
    watchers.unwatch(2, path);
    expect(watchers.watchedPaths()).toEqual([path]);
    watchers.unwatch(1, path);
    expect(watchers.watchedPaths()).toEqual([]);
    expect(closed).toEqual([path]);
  });

  it('folds a burst of events into one message for each window', async () => {
    const { factory, fire } = fakeFactory();
    const sent: Array<[number, FileChange]> = [];
    const watchers = new FileWatchers((id, change) => sent.push([id, change]), factory, 20);
    const path = join(dir, 'a.txt');
    writeFileSync(path, 'x');
    watchers.watch(1, path);
    watchers.watch(2, path);
    for (let i = 0; i < 5; i++) fire.get(path)?.();
    await waitFor(() => sent.length === 2);
    await new Promise((r) => setTimeout(r, 60));
    expect(sent).toEqual([
      [1, { path, change: 'changed', mtimeMs: statSync(path).mtimeMs }],
      [2, { path, change: 'changed', mtimeMs: statSync(path).mtimeMs }],
    ]);
  });

  it("marks the app's own write, once, and ignores writes to unwatched paths", async () => {
    const { factory, fire } = fakeFactory();
    const sent: FileChange[] = [];
    const watchers = new FileWatchers((_id, change) => sent.push(change), factory, 10);
    const path = join(dir, 'own.txt');
    writeFileSync(path, 'x');
    watchers.noteWrite(path, statSync(path).mtimeMs);
    watchers.watch(1, path);
    watchers.noteWrite(path, statSync(path).mtimeMs);
    fire.get(path)?.();
    await waitFor(() => sent.length === 1);
    expect(sent[0]).toEqual({
      path,
      change: 'changed',
      mtimeMs: statSync(path).mtimeMs,
      ownWrite: true,
    });
    fire.get(path)?.();
    await waitFor(() => sent.length === 2);
    expect(sent[1]?.ownWrite).toBeUndefined();
  });

  it.skipIf(process.platform === 'win32')(
    'marks a write named by its real path when the file is watched through a symlink',
    async () => {
      const { factory, fire } = fakeFactory();
      const sent: FileChange[] = [];
      const watchers = new FileWatchers((_id, change) => sent.push(change), factory, 10);
      const realFolder = join(dir, 'real');
      mkdirSync(realFolder);
      symlinkSync(realFolder, join(dir, 'link'));
      const realPath = join(realFolder, 'own.txt');
      const linkedPath = join(dir, 'link', 'own.txt');
      writeFileSync(realPath, 'x');
      watchers.watch(1, linkedPath);
      watchers.noteWrite(realPath, statSync(realPath).mtimeMs);
      fire.get(linkedPath)?.();
      await waitFor(() => sent.length === 1);
      expect(sent[0]).toMatchObject({ path: linkedPath, change: 'changed', ownWrite: true });
    },
  );

  it('does not mark a later outside write', async () => {
    const { factory, fire } = fakeFactory();
    const sent: FileChange[] = [];
    const watchers = new FileWatchers((_id, change) => sent.push(change), factory, 10);
    const path = join(dir, 'later.txt');
    writeFileSync(path, 'x');
    watchers.watch(1, path);
    watchers.noteWrite(path, statSync(path).mtimeMs - 1000);
    fire.get(path)?.();
    await waitFor(() => sent.length === 1);
    expect(sent[0]?.ownWrite).toBeUndefined();
  });

  it('reports a deleted file', async () => {
    const { factory, fire } = fakeFactory();
    const sent: FileChange[] = [];
    const watchers = new FileWatchers((_id, change) => sent.push(change), factory, 10);
    const path = join(dir, 'gone.txt');
    watchers.watch(1, path);
    fire.get(path)?.();
    await waitFor(() => sent.length === 1);
    expect(sent[0]).toEqual({ path, change: 'deleted', mtimeMs: null });
  });

  it('stops everything a window watched', () => {
    const { factory, closed } = fakeFactory();
    const watchers = new FileWatchers(() => undefined, factory, 10);
    watchers.watch(1, join(dir, 'a'));
    watchers.watch(1, join(dir, 'b'));
    watchers.watch(2, join(dir, 'b'));
    watchers.unwatchWindow(1);
    expect(closed).toEqual([join(dir, 'a')]);
    expect(watchers.watchedPaths()).toEqual([join(dir, 'b')]);
  });

  it('closes all watchers on shutdown', async () => {
    const { factory, closed } = fakeFactory();
    const watchers = new FileWatchers(() => undefined, factory, 10);
    watchers.watch(1, join(dir, 'a'));
    watchers.watch(2, join(dir, 'b'));
    await watchers.closeAll();
    expect(closed.sort()).toEqual([join(dir, 'a'), join(dir, 'b')]);
  });

  it('with chokidar, reports an atomic rename save as a change and keeps watching', async () => {
    const sent: FileChange[] = [];
    const watchers = new FileWatchers((_id, change) => sent.push(change));
    const path = join(dir, 'doc.md');
    writeFileSync(path, 'one');
    watchers.watch(1, path);
    // Give the native watcher time to start.
    await new Promise((r) => setTimeout(r, 300));

    writeFileSync(join(dir, '.doc.tmp'), 'two');
    renameSync(join(dir, '.doc.tmp'), path);
    await waitFor(() => sent.length > 0);
    expect(sent.at(-1)).toMatchObject({ path, change: 'changed' });

    const before = sent.length;
    await new Promise((r) => setTimeout(r, 200));
    writeFileSync(path, 'three');
    await waitFor(() => sent.length > before);
    expect(sent.at(-1)).toEqual({ path, change: 'changed', mtimeMs: statSync(path).mtimeMs });

    const beforeDelete = sent.length;
    unlinkSync(path);
    await waitFor(() => sent.slice(beforeDelete).some((c) => c.change === 'deleted'));
    await watchers.closeAll();
  }, 10000);
});
