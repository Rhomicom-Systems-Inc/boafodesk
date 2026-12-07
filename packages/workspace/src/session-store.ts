import { readFile, rename, stat } from 'node:fs/promises';
import type { SerializedTab, WindowSession } from '@kentedesk/contracts';
import { DebouncedWriter, writeFileAtomic } from './atomic-file';
import { collectBufferIds } from './buffer-store';
import {
  parseSessionFile,
  SESSION_VERSION,
  type SavedWindow,
  type SessionFile,
} from './session-schema';

export type LoadResult = 'loaded' | 'missing' | 'invalid';

export interface SessionStoreOptions {
  readonly file: string;
  readonly delayMs?: number;
  readonly onError?: (error: unknown) => void;
}

export function emptyWindow(): SavedWindow {
  return {
    bounds: null,
    maximized: false,
    fullScreen: false,
    distractionFree: false,
    session: null,
  };
}

/** The most tabs the session schema accepts for one window. */
const MAX_TABS_PER_WINDOW = 500;

function withTabs(session: WindowSession | null, tabs: readonly SerializedTab[]): WindowSession {
  const base: WindowSession = session ?? {
    layout: null,
    tabs: [],
    activeTabId: null,
    sidebarView: null,
    dirtyTabs: 0,
  };
  // The restore adds a panel for every tab the saved layout does not show.
  return { ...base, tabs: [...base.tabs, ...tabs] };
}

/**
 * The windows of the app and what each shows, written to `session.json` at
 * most once a second and on quit.
 *
 * Open windows are keyed by their runtime id. Windows that are saved but not
 * open wait in `pending`: the windows of the last run until they are
 * restored, or the last window the user closed (hot exit keeps it).
 */
export class SessionStore {
  private readonly open = new Map<number, SavedWindow>();
  private pending: SavedWindow[] = [];
  private readonly writer: DebouncedWriter;
  /** False when an unreadable session file could not be moved aside, so it must not be overwritten. */
  private writable = true;
  private loadedMtime: number | null = null;

  constructor(private readonly options: SessionStoreOptions) {
    this.writer = new DebouncedWriter(
      options.delayMs ?? 1000,
      async () => {
        if (this.writable) await writeFileAtomic(options.file, JSON.stringify(this.toFile()));
      },
      options.onError ?? ((error) => console.error('[workspace] Session write failed:', error)),
    );
  }

  /**
   * Reads the last run's windows into `pending`. A file that cannot be read
   * or parsed is renamed to session.json.bak (replacing an older one) before
   * anything writes, so the user can still recover it.
   */
  async load(): Promise<LoadResult> {
    const file = this.options.file;
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
      this.options.onError?.(error);
      await this.moveAside();
      return 'invalid';
    }
    const parsed = parseSessionFile(text);
    if (!parsed.ok) {
      this.options.onError?.(new Error(parsed.error));
      await this.moveAside();
      return 'invalid';
    }
    try {
      this.loadedMtime = (await stat(file)).mtimeMs;
    } catch (error) {
      this.options.onError?.(error);
      return 'invalid';
    }
    this.pending = parsed.file.windows;
    return 'loaded';
  }

  /** When the session file read by load() was last written, or null if none was read. */
  get loadedMtimeMs(): number | null {
    return this.loadedMtime;
  }

  private async moveAside(): Promise<void> {
    try {
      await rename(this.options.file, `${this.options.file}.bak`);
    } catch (error) {
      this.writable = false;
      this.options.onError?.(error);
    }
  }

  /** Buffer ids referenced by any saved or open window. */
  referencedBufferIds(): Set<string> {
    const windows = [...this.open.values(), ...this.pending];
    return collectBufferIds(windows.flatMap((w) => (w.session ? w.session.tabs : [])));
  }

  /** Removes and returns the saved windows that are not open, to restore them. */
  takePending(): SavedWindow[] {
    const windows = this.pending;
    this.pending = [];
    return windows;
  }

  /** Records a newly opened window, with what it should restore. */
  attach(windowId: number, saved: SavedWindow = emptyWindow()): void {
    this.open.set(windowId, saved);
    this.writer.schedule();
  }

  get(windowId: number): SavedWindow | undefined {
    return this.open.get(windowId);
  }

  updateSession(windowId: number, session: WindowSession): void {
    this.update(windowId, { session });
  }

  update(windowId: number, patch: Partial<SavedWindow>): void {
    const current = this.open.get(windowId);
    if (!current) return;
    this.open.set(windowId, { ...current, ...patch });
    this.writer.schedule();
  }

  /**
   * Adds tabs that were on their way to this window to what it saves. A
   * window whose renderer never reported gets a session holding only them.
   */
  addTabs(windowId: number, tabs: readonly SerializedTab[]): void {
    const current = this.open.get(windowId);
    if (!current || tabs.length === 0) return;
    if ((current.session?.tabs.length ?? 0) + tabs.length > MAX_TABS_PER_WINDOW) {
      this.addPendingWindow(tabs);
      return;
    }
    this.update(windowId, { session: withTabs(current.session, tabs) });
  }

  /** Saves tabs that have no window left as a window of their own for the next start. */
  addPendingWindow(tabs: readonly SerializedTab[]): void {
    if (tabs.length === 0) return;
    for (let start = 0; start < tabs.length; start += MAX_TABS_PER_WINDOW) {
      const chunk = tabs.slice(start, start + MAX_TABS_PER_WINDOW);
      this.pending.push({ ...emptyWindow(), session: withTabs(null, chunk) });
    }
    this.writer.schedule();
  }

  /** The user closed this window while others stay open: forget it. */
  remove(windowId: number): void {
    if (this.open.delete(windowId)) this.writer.schedule();
  }

  /** The window closed but its state stays saved for the next start (hot exit). */
  keep(windowId: number): void {
    const saved = this.open.get(windowId);
    if (!saved) return;
    this.open.delete(windowId);
    this.pending.push(saved);
    this.writer.schedule();
  }

  toFile(): SessionFile {
    return { version: SESSION_VERSION, windows: [...this.open.values(), ...this.pending] };
  }

  flush(): Promise<void> {
    return this.writer.flush();
  }
}
