import { Osc7Tracker } from './osc7';
import { ScrollbackBuffer } from './scrollback';

export const DEFAULT_SCROLLBACK_LIMIT = 1024 * 1024;

export interface SessionRecord {
  readonly id: string;
  /** The window whose renderer receives this session's output, or null while detached. */
  windowId: number | null;
  pid: number | null;
  /** The terminal tab's stable id, or null when the tab sent none. */
  readonly restoreId: string | null;
  /** The folder the shell started in. */
  readonly startCwd: string;
  /** Follows the folder the shell reports with OSC 7. */
  readonly osc7: Osc7Tracker;
  readonly scrollback: ScrollbackBuffer;
}

/**
 * Tracks live pty sessions: which window each one is attached to and its
 * recent output. Pure bookkeeping, so it can be unit tested without Electron.
 */
export class SessionTable {
  private readonly sessions = new Map<string, SessionRecord>();

  constructor(private readonly scrollbackLimit = DEFAULT_SCROLLBACK_LIMIT) {}

  add(id: string, windowId: number, restoreId: string | null = null, startCwd = ''): SessionRecord {
    if (this.sessions.has(id)) throw new Error(`Duplicate session: ${id}`);
    const record: SessionRecord = {
      id,
      windowId,
      pid: null,
      restoreId,
      startCwd,
      osc7: new Osc7Tracker(),
      scrollback: new ScrollbackBuffer(this.scrollbackLimit),
    };
    this.sessions.set(id, record);
    return record;
  }

  get(id: string): SessionRecord | undefined {
    return this.sessions.get(id);
  }

  list(): SessionRecord[] {
    return [...this.sessions.values()];
  }

  has(id: string): boolean {
    return this.sessions.has(id);
  }

  /** Routes the session to `windowId` and returns the output so far, or null if unknown. */
  attach(id: string, windowId: number): string | null {
    const record = this.sessions.get(id);
    if (!record) return null;
    record.windowId = windowId;
    return record.scrollback.snapshot();
  }

  isAttachedTo(id: string, windowId: number): boolean {
    return this.sessions.get(id)?.windowId === windowId;
  }

  /** Stores output and returns the window to forward it to, if any. */
  append(id: string, data: string): number | null {
    const record = this.sessions.get(id);
    if (!record) return null;
    record.scrollback.append(data);
    record.osc7.push(data);
    return record.windowId;
  }

  remove(id: string): SessionRecord | undefined {
    const record = this.sessions.get(id);
    this.sessions.delete(id);
    return record;
  }

  /** Detaches every session routed to a window that went away. Returns their ids. */
  detachWindow(windowId: number): string[] {
    const ids: string[] = [];
    for (const record of this.sessions.values()) {
      if (record.windowId === windowId) {
        record.windowId = null;
        ids.push(record.id);
      }
    }
    return ids;
  }

  /** Removes and returns every session. */
  clear(): SessionRecord[] {
    const all = [...this.sessions.values()];
    this.sessions.clear();
    return all;
  }

  get size(): number {
    return this.sessions.size;
  }
}
