import { readFile } from 'node:fs/promises';
import type { WindowSession } from '@kentedesk/contracts';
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

  constructor(private readonly options: SessionStoreOptions) {
    this.writer = new DebouncedWriter(
      options.delayMs ?? 1000,
      () => writeFileAtomic(options.file, JSON.stringify(this.toFile())),
      options.onError ?? ((error) => console.error('[workspace] Session write failed:', error)),
    );
  }

  /** Reads the last run's windows into `pending`. */
  async load(): Promise<LoadResult> {
    let text: string;
    try {
      text = await readFile(this.options.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
      this.options.onError?.(error);
      return 'invalid';
    }
    const parsed = parseSessionFile(text);
    if (!parsed.ok) {
      this.options.onError?.(new Error(parsed.error));
      return 'invalid';
    }
    this.pending = parsed.file.windows;
    return 'loaded';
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
