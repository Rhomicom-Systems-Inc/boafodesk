import { stat } from 'node:fs/promises';
import { watch as chokidarWatch } from 'chokidar';
import type { EventPayload } from '@boafodesk/contracts';
import { canonicalPath, isCaseInsensitive } from './paths';

export const WATCH_DEBOUNCE_MS = 100;

export type FileChange = EventPayload<'file:changed'>;

function comparable(path: string): string {
  return isCaseInsensitive() ? path.toLowerCase() : path;
}

/** A running watcher on one path. */
export interface PathWatcher {
  close(): Promise<void>;
}

/** Starts watching `path` and calls `onEvent` on any change to it. */
export type WatcherFactory = (path: string, onEvent: () => void) => PathWatcher;

/**
 * Chokidar merges the unlink and add of an atomic save (write to a temporary
 * file, rename over the original) into one change, and keeps watching the
 * path after it was replaced or deleted.
 */
export const chokidarFactory: WatcherFactory = (path, onEvent) => {
  const watcher = chokidarWatch(path, { ignoreInitial: true, persistent: true, atomic: true });
  watcher.on('all', () => onEvent());
  watcher.on('error', (error) => console.error('File watcher failed:', error));
  return watcher;
};

interface Entry {
  readonly watcher: PathWatcher;
  /** Watch count per window. */
  readonly windows: Map<number, number>;
  timer: ReturnType<typeof setTimeout> | null;
}

/**
 * Watches files for windows that show them. One watcher per path, shared by
 * every window, counted per window so a window with the same file in two
 * tabs keeps watching until both tabs stop. Bursts of events are folded
 * into one message after a short pause, with the file's state at that time.
 */
export class FileWatchers {
  private readonly entries = new Map<string, Entry>();
  /** Modified time of the app's own last write, per watched path. */
  private readonly ownWrites = new Map<string, number>();

  constructor(
    private readonly send: (windowId: number, change: FileChange) => void,
    private readonly createWatcher: WatcherFactory = chokidarFactory,
    private readonly debounceMs = WATCH_DEBOUNCE_MS,
  ) {}

  watch(windowId: number, path: string): void {
    let entry = this.entries.get(path);
    if (!entry) {
      const created: Entry = {
        windows: new Map(),
        timer: null,
        watcher: this.createWatcher(path, () => this.schedule(path)),
      };
      this.entries.set(path, created);
      entry = created;
    }
    entry.windows.set(windowId, (entry.windows.get(windowId) ?? 0) + 1);
  }

  unwatch(windowId: number, path: string): void {
    const entry = this.entries.get(path);
    const count = entry?.windows.get(windowId);
    if (!entry || count === undefined) return;
    if (count > 1) entry.windows.set(windowId, count - 1);
    else entry.windows.delete(windowId);
    if (entry.windows.size === 0) this.stop(path, entry);
  }

  /**
   * Marks the version of `path` with this modified time as written by the app.
   * The next change reported for it carries ownWrite when the time matches.
   * A tab may watch the file through a symlinked folder while the writer
   * names its real path, so watched paths are matched by where they lead.
   */
  noteWrite(path: string, mtimeMs: number): void {
    if (this.entries.has(path)) {
      this.ownWrites.set(path, mtimeMs);
      return;
    }
    const real = comparable(canonicalPath(path));
    for (const watched of this.entries.keys()) {
      if (comparable(canonicalPath(watched)) === real) this.ownWrites.set(watched, mtimeMs);
    }
  }

  /** Stops everything a window watched, e.g. when it closes. */
  unwatchWindow(windowId: number): void {
    for (const [path, entry] of [...this.entries]) {
      entry.windows.delete(windowId);
      if (entry.windows.size === 0) this.stop(path, entry);
    }
  }

  async closeAll(): Promise<void> {
    const closing = [...this.entries].map(([path, entry]) => this.stop(path, entry));
    await Promise.all(closing);
  }

  /** Paths watched right now. For tests. */
  watchedPaths(): string[] {
    return [...this.entries.keys()];
  }

  private schedule(path: string): void {
    const entry = this.entries.get(path);
    if (!entry) return;
    if (entry.timer !== null) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => {
      entry.timer = null;
      void this.report(path, entry);
    }, this.debounceMs);
  }

  private async report(path: string, entry: Entry): Promise<void> {
    let change: FileChange;
    try {
      const info = await stat(path);
      change = { path, change: 'changed', mtimeMs: info.mtimeMs };
      if (this.ownWrites.get(path) === info.mtimeMs) change.ownWrite = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        console.error('Could not check a watched file:', error);
        return;
      }
      change = { path, change: 'deleted', mtimeMs: null };
    }
    this.ownWrites.delete(path);
    // The last window may have stopped watching while stat ran.
    if (this.entries.get(path) !== entry) return;
    for (const windowId of entry.windows.keys()) this.send(windowId, change);
  }

  private async stop(path: string, entry: Entry): Promise<void> {
    if (entry.timer !== null) clearTimeout(entry.timer);
    entry.timer = null;
    this.entries.delete(path);
    this.ownWrites.delete(path);
    try {
      await entry.watcher.close();
    } catch (error) {
      console.error('Could not stop a file watcher:', error);
    }
  }
}
