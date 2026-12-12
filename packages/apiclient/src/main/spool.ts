import { randomBytes, randomUUID } from 'node:crypto';
import { chmod, copyFile, mkdir, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { SpoolTarget } from '../shared/api-host-protocol';
import { messageOf } from './files';

/**
 * Spool files for large and binary response bodies (decision record 0026,
 * item B). The folder is 0700; api-host creates each file 0600 with the
 * exclusive flag at a random name main chose. Files go when the tab releases
 * them or closes, on quit, and in a sweep at startup.
 */
export class Spool {
  private readonly files = new Map<string, { path: string; tabId: string }>();

  constructor(private readonly dir: string) {}

  /** Creates the folder (0700) and deletes whatever an earlier run left there. */
  async sweep(): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await chmod(this.dir, 0o700);
    for (const name of await readdir(this.dir)) {
      await rm(join(this.dir, name), { force: true, recursive: true });
    }
  }

  /** A new target for one response of the tab. The file exists only once api-host writes it. */
  allocate(tabId: string): SpoolTarget {
    const spoolId = randomUUID();
    const path = join(this.dir, randomBytes(16).toString('hex'));
    this.files.set(spoolId, { path, tabId });
    return { spoolId, path };
  }

  path(spoolId: string): string | null {
    return this.files.get(spoolId)?.path ?? null;
  }

  async release(spoolId: string): Promise<void> {
    const entry = this.files.get(spoolId);
    if (!entry) return;
    this.files.delete(spoolId);
    await this.remove(entry.path);
  }

  /** Forgets the target and deletes its file, also when it was released already. */
  async discard(target: SpoolTarget): Promise<void> {
    this.files.delete(target.spoolId);
    await this.remove(target.path);
  }

  async releaseTab(tabId: string): Promise<void> {
    const ids = [...this.files].filter(([, entry]) => entry.tabId === tabId).map(([id]) => id);
    for (const spoolId of ids) await this.release(spoolId);
  }

  async releaseAll(): Promise<void> {
    for (const spoolId of [...this.files.keys()]) await this.release(spoolId);
  }

  /** Copies a spool file to where the user chose. */
  async saveAs(spoolId: string, destination: string): Promise<void> {
    const path = this.path(spoolId);
    if (path === null) throw new Error('Unknown spool file');
    await copyFile(path, destination);
  }

  private async remove(path: string): Promise<void> {
    try {
      await rm(path, { force: true });
    } catch (error) {
      console.error(`apiclient: could not delete a spool file: ${messageOf(error)}`);
    }
  }
}
