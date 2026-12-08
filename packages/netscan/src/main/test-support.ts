import type { Migration, ScanHost, SqlDatabase } from '@boafodesk/contracts';
// @boafodesk/storage is not a dependency of this package, so tests reach its
// source by path. Adding it as a devDependency would let them import it by name.
import { applyMigrations, createSqlDatabase, openDatabase } from '../../../storage/src/index';
import { netscanMigrations } from './store';

/** An in-memory SQLite database with the netscan tables. */
export function memoryDatabase(): { db: SqlDatabase; close(): void } {
  const storage = openDatabase(':memory:');
  applyMigrations(
    storage.db,
    new Map<string, readonly Migration[]>([['netscan', netscanMigrations]]),
  );
  return { db: createSqlDatabase(storage.db), close: () => storage.close() };
}

/** An alive host with nothing else known, plus `change`. */
export const host = (ip: string, change: Partial<ScanHost> = {}): ScanHost => ({
  ip,
  alive: true,
  rttMs: 1,
  mac: null,
  vendor: null,
  reverseDns: null,
  mdnsName: null,
  netbiosName: null,
  openPorts: null,
  ...change,
});
