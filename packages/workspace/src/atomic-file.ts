import { randomUUID } from 'node:crypto';
import { mkdir, open, rename as fsRename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';

/** Errors a rename can hit on Windows while another process (an indexer, a virus scanner) holds the file. */
const TRANSIENT_RENAME_ERRORS = new Set(['EPERM', 'EBUSY', 'EACCES']);
const RENAME_RETRY_DELAYS_MS = [10, 30, 60, 120, 250];

/** Renames `from` to `to`, retrying a few times with a growing pause on transient errors. */
export async function renameWithRetry(
  from: string,
  to: string,
  rename: (from: string, to: string) => Promise<void> = fsRename,
  delaysMs: readonly number[] = RENAME_RETRY_DELAYS_MS,
): Promise<void> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const delay = delaysMs[attempt];
      if (delay === undefined || code === undefined || !TRANSIENT_RENAME_ERRORS.has(code)) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

/**
 * Writes a file so that readers only ever see the old or the new content:
 * the data goes to a temporary file in the same folder, is flushed to disk,
 * and then replaces the target with a rename.
 */
export async function writeFileAtomic(path: string, data: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temp = `${path}.${randomUUID()}.tmp`;
  try {
    const handle = await open(temp, 'w');
    try {
      await handle.writeFile(data, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await renameWithRetry(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

/** How many failed writes in a row a DebouncedWriter retries on its own. */
export const MAX_WRITE_RETRIES = 5;

/**
 * Runs `write` at most once per `delayMs` after `schedule()`, and never two
 * writes at the same time. The first call starts the timer and later calls
 * within the delay join it, so steady typing still saves every `delayMs`.
 * A failed write is reported and tried again after the delay, up to
 * MAX_WRITE_RETRIES times in a row.
 */
export class DebouncedWriter {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private chain: Promise<void> = Promise.resolve();
  private failures = 0;

  constructor(
    private readonly delayMs: number,
    private readonly write: () => Promise<void>,
    private readonly onError: (error: unknown) => void,
  ) {}

  get pending(): boolean {
    return this.timer !== null;
  }

  schedule(): void {
    if (this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run();
    }, this.delayMs);
  }

  /** Writes now if a write is scheduled. Resolves when every write so far has finished. */
  flush(): Promise<void> {
    if (this.timer === null) return this.chain;
    clearTimeout(this.timer);
    this.timer = null;
    return this.run();
  }

  /** Drops a scheduled write. A write already running still finishes. */
  cancel(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private run(): Promise<void> {
    this.chain = this.chain
      .then(() => this.write())
      .then(
        () => {
          this.failures = 0;
        },
        (error: unknown) => {
          this.onError(error);
          this.failures += 1;
          // The data is still only in memory, so try again rather than wait for the next change.
          if (this.failures <= MAX_WRITE_RETRIES) this.schedule();
          else this.failures = 0;
        },
      );
    return this.chain;
  }
}
