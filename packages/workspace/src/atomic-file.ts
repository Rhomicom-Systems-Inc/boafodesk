import { randomUUID } from 'node:crypto';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';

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
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

/**
 * Runs `write` at most once per `delayMs` after `schedule()`, and never two
 * writes at the same time. The first call starts the timer and later calls
 * within the delay join it, so steady typing still saves every `delayMs`.
 */
export class DebouncedWriter {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private chain: Promise<void> = Promise.resolve();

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
    this.chain = this.chain.then(() => this.write()).catch(this.onError);
    return this.chain;
  }
}
