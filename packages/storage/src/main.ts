import type { Migration } from '@kentedesk/contracts';
import { openDatabase, type Storage } from './database';
import { storageMigrations } from './kv';
import { applyMigrations } from './migrations';

export * from './index';

interface StorageHost {
  readonly migrations: ReadonlyMap<string, readonly Migration[]>;
  onShutdown(listener: () => void): void;
}

/**
 * Opens the database, applies the storage migrations plus those registered by other packages,
 * and closes the database on shutdown. Returns undefined after calling `onFatal` if opening or
 * migrating fails, so the app never runs on a half-migrated database.
 */
export function initStorage(
  host: StorageHost,
  filePath: string,
  onFatal: (message: string) => void,
): Storage | undefined {
  let storage: Storage | undefined;
  try {
    if (host.migrations.has('storage')) {
      throw new Error('The migration owner "storage" is reserved for the storage package.');
    }
    storage = openDatabase(filePath);
    const all = new Map(host.migrations);
    all.set('storage', storageMigrations);
    applyMigrations(storage.db, all);
  } catch (error) {
    storage?.close();
    const reason = error instanceof Error ? error.message : String(error);
    onFatal(`Kentedesk could not open its database at ${filePath}.\n\n${reason}`);
    return undefined;
  }
  const opened = storage;
  host.onShutdown(() => opened.close());
  return opened;
}
