import { readdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { DebouncedWriter, writeFileAtomic } from './atomic-file';

export { collectBufferIds } from './buffer-ids';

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
  /** Buffers read from backups at startup, with each backup's mtime. Only these may be cleaned up. */
  private readonly loaded = new Map<string, number>();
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
        const path = join(dir, name);
        const parsed = backupSchema.parse(JSON.parse(await readFile(path, 'utf8')));
        if (parsed.bufferId !== bufferId) throw new Error(`Backup ${name} names another buffer`);
        const { mtimeMs } = await stat(path);
        this.buffers.set(bufferId, { text: parsed.text, dirty: parsed.dirty });
        this.loaded.set(bufferId, mtimeMs);
      } catch (error) {
        this.onError(error);
      }
    }
  }

  /**
   * Removes buffers loaded from backups that no saved tab refers to, for
   * example the buffer of a tab whose window was closed. Only backups older
   * than `sessionMtimeMs`, the last write of the session file that lists the
   * tabs, are removed: a newer backup may belong to a tab the session never
   * saw. Buffers created in this run are never removed here.
   */
  async removeUnreferenced(
    referenced: ReadonlySet<string>,
    sessionMtimeMs: number,
  ): Promise<string[]> {
    const removed: string[] = [];
    for (const [bufferId, mtimeMs] of [...this.loaded]) {
      if (referenced.has(bufferId) || mtimeMs > sessionMtimeMs) continue;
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
