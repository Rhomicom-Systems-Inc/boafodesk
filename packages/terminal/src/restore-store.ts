import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { SecretStore } from '@boafodesk/contracts';

/** How much scrollback a saved terminal keeps. */
export const MAX_SAVED_LINES = 10_000;
/** Saved terminals older than this are deleted at startup. */
export const MAX_SAVED_AGE_MS = 30 * 24 * 60 * 60 * 1000;

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;
const SUFFIX = '.bin';

const savedSchema = z.object({
  v: z.literal(1),
  cwd: z.string().max(4096),
  scrollback: z.string(),
});

export interface SavedTerminal {
  cwd: string;
  scrollback: string;
}

/**
 * Saved folder and scrollback of local terminals, one file per restoreId in
 * `<userData>/terminals`. Each file is sealed with the SecretStore because
 * scrollback can hold anything the user typed or a program printed. Does not
 * depend on Electron.
 */
export class RestoreStore {
  constructor(
    private readonly dir: string,
    private readonly secrets: () => SecretStore | null,
  ) {}

  private path(restoreId: string): string | null {
    return SAFE_ID.test(restoreId) ? join(this.dir, restoreId + SUFFIX) : null;
  }

  /**
   * Seals and writes a terminal. Returns false, writing nothing, when the
   * SecretStore is missing or unavailable (for example a locked vault).
   */
  async save(restoreId: string, terminal: SavedTerminal): Promise<boolean> {
    const file = this.path(restoreId);
    if (!file) throw new Error('Invalid restore id');
    const secrets = this.secrets();
    if (!secrets || !secrets.available()) return false;
    const sealed = secrets.seal(JSON.stringify({ v: 1, ...terminal }));
    await mkdir(this.dir, { recursive: true });
    const temporary = `${file}.${process.pid}.tmp`;
    try {
      await writeFile(temporary, sealed, { mode: 0o600 });
      await rename(temporary, file);
    } catch (error) {
      await rm(temporary, { force: true });
      throw error;
    }
    return true;
  }

  /**
   * Reads a saved terminal and deletes its file. Returns null when there is
   * none, when it is unreadable, or when the SecretStore cannot open it now.
   * A file the SecretStore cannot open while it is available is damaged or
   * sealed elsewhere, so it is deleted. While the store is unavailable the
   * file stays, in case the vault is unlocked later.
   */
  async take(restoreId: string): Promise<SavedTerminal | null> {
    const file = this.path(restoreId);
    if (!file) return null;
    let sealed: Buffer;
    try {
      sealed = await readFile(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    const secrets = this.secrets();
    if (!secrets || !secrets.available()) return null;
    await rm(file, { force: true });
    try {
      const parsed = savedSchema.safeParse(JSON.parse(secrets.unseal(sealed)));
      return parsed.success ? { cwd: parsed.data.cwd, scrollback: parsed.data.scrollback } : null;
    } catch {
      return null;
    }
  }

  async remove(restoreId: string): Promise<void> {
    const file = this.path(restoreId);
    if (file) await rm(file, { force: true });
  }

  /** Deletes saved terminals not written within `maxAgeMs`, and leftover temporary files. */
  async purgeOlderThan(maxAgeMs: number, now: number = Date.now()): Promise<number> {
    let names: string[];
    try {
      names = await readdir(this.dir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0;
      throw error;
    }
    let removed = 0;
    for (const name of names) {
      if (!name.endsWith(SUFFIX) && !name.endsWith('.tmp')) continue;
      const file = join(this.dir, name);
      try {
        const info = await stat(file);
        if (now - info.mtimeMs > maxAgeMs) {
          await rm(file, { force: true });
          removed += 1;
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    return removed;
  }
}
