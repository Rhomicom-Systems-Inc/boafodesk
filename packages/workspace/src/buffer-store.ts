import { readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { DebouncedWriter, writeFileAtomic } from './atomic-file';

export interface BufferEntry {
  readonly text: string;
  readonly dirty: boolean;
}

export interface BufferStoreOptions {
  /** Folder for hot exit backups (<bufferId>.json). Without it buffers stay in memory only. */
  readonly backupDir?: string;
  /** How long a buffer's backup waits after a change. */
  readonly delayMs?: number;
  readonly onError?: (error: unknown) => void;
}

/** Buffer ids become file names, so only these characters are allowed. */
const bufferIdPattern = /^[A-Za-z0-9_-]{1,128}$/;

export function isValidBufferId(bufferId: string): boolean {
  return bufferIdPattern.test(bufferId);
}

function checkBufferId(bufferId: string): void {
  if (!isValidBufferId(bufferId)) throw new Error('Invalid buffer id');
}

const backupSchema = z.object({
  version: z.literal(1),
  bufferId: z.string(),
  text: z.string(),
  dirty: z.boolean(),
});

const BACKUP_SUFFIX = '.json';

/**
 * Unsaved editor buffers, held in main so they survive a tab moving between
 * windows, a renderer crash and a restart (hot exit). Every change is copied
 * to `<backupDir>/<bufferId>.json` a moment later and on quit.
 */
export class BufferStore {
  private readonly buffers = new Map<string, BufferEntry>();
  private readonly writers = new Map<string, DebouncedWriter>();
  /** Buffers read from backups at startup, the only ones cleanup may remove. */
  private readonly loaded = new Set<string>();
  private readonly delayMs: number;
  private readonly onError: (error: unknown) => void;

  constructor(private readonly options: BufferStoreOptions = {}) {
    this.delayMs = options.delayMs ?? 500;
    this.onError =
      options.onError ?? ((error) => console.error('[workspace] Buffer backup failed:', error));
  }

  get(bufferId: string): BufferEntry | null {
    checkBufferId(bufferId);
    return this.buffers.get(bufferId) ?? null;
  }

  set(bufferId: string, text: string, dirty: boolean): void {
    checkBufferId(bufferId);
    this.buffers.set(bufferId, { text, dirty });
    this.writer(bufferId)?.schedule();
  }

  delete(bufferId: string): boolean {
    checkBufferId(bufferId);
    const existed = this.buffers.delete(bufferId);
    this.loaded.delete(bufferId);
    // The writer removes the file when the buffer is gone, after any write in flight.
    const writer = this.writer(bufferId);
    if (writer) {
      writer.schedule();
      void writer.flush().then(() => {
        if (!this.buffers.has(bufferId) && !writer.pending) this.writers.delete(bufferId);
      });
    }
    return existed;
  }

  get size(): number {
    return this.buffers.size;
  }

  /** Reads the backups written by the last run. Unreadable backups are logged and skipped. */
  async load(): Promise<void> {
    const dir = this.options.backupDir;
    if (!dir) return;
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    for (const name of names) {
      if (!name.endsWith(BACKUP_SUFFIX)) continue;
      const bufferId = name.slice(0, -BACKUP_SUFFIX.length);
      if (!isValidBufferId(bufferId)) continue;
      try {
        const parsed = backupSchema.parse(JSON.parse(await readFile(join(dir, name), 'utf8')));
        if (parsed.bufferId !== bufferId) throw new Error(`Backup ${name} names another buffer`);
        this.buffers.set(bufferId, { text: parsed.text, dirty: parsed.dirty });
        this.loaded.add(bufferId);
      } catch (error) {
        this.onError(error);
      }
    }
  }

  /**
   * Removes buffers loaded from backups that no saved tab refers to, for
   * example the buffer of a tab whose window was closed. Buffers created in
   * this run are never removed here.
   */
  async removeUnreferenced(referenced: ReadonlySet<string>): Promise<string[]> {
    const removed: string[] = [];
    for (const bufferId of [...this.loaded]) {
      if (referenced.has(bufferId)) continue;
      this.delete(bufferId);
      removed.push(bufferId);
    }
    await this.flush();
    return removed;
  }

  /** Writes every pending backup now. */
  async flush(): Promise<void> {
    await Promise.all([...this.writers.values()].map((writer) => writer.flush()));
  }

  private writer(bufferId: string): DebouncedWriter | null {
    const dir = this.options.backupDir;
    if (!dir) return null;
    let writer = this.writers.get(bufferId);
    if (!writer) {
      const file = join(dir, `${bufferId}${BACKUP_SUFFIX}`);
      writer = new DebouncedWriter(
        this.delayMs,
        async () => {
          const entry = this.buffers.get(bufferId);
          if (!entry) {
            await rm(file, { force: true });
            return;
          }
          await writeFileAtomic(file, JSON.stringify({ version: 1, bufferId, ...entry }));
        },
        this.onError,
      );
      this.writers.set(bufferId, writer);
    }
    return writer;
  }
}

/**
 * Every `bufferId` string found anywhere in tab states. Tab states are owned
 * by their kinds, so the walk does not assume a shape.
 */
export function collectBufferIds(states: readonly unknown[]): Set<string> {
  const found = new Set<string>();
  const visit = (value: unknown, depth: number): void => {
    if (depth > 20 || value === null || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    for (const [key, child] of Object.entries(value)) {
      if (key === 'bufferId' && typeof child === 'string') found.add(child);
      else visit(child, depth + 1);
    }
  };
  for (const state of states) visit(state, 0);
  return found;
}
