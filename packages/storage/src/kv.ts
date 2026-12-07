import type Database from 'better-sqlite3';
import type { Migration } from '@kentedesk/contracts';

export const storageMigrations: readonly Migration[] = [
  {
    version: 1,
    name: 'create kv table',
    up: (db) =>
      db.exec(`CREATE TABLE kv (
        namespace TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (namespace, key)
      )`),
  },
];

/** A small key-value store. Values are JSON-encoded. */
export class KvStore {
  private readonly getStmt: Database.Statement;
  private readonly setStmt: Database.Statement;
  private readonly deleteStmt: Database.Statement;

  constructor(db: Database.Database) {
    this.getStmt = db.prepare('SELECT value FROM kv WHERE namespace = ? AND key = ?');
    this.setStmt = db.prepare(
      `INSERT INTO kv (namespace, key, value, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    );
    this.deleteStmt = db.prepare('DELETE FROM kv WHERE namespace = ? AND key = ?');
  }

  get<T>(namespace: string, key: string): T | undefined {
    const row = this.getStmt.get(namespace, key) as { value: string } | undefined;
    return row === undefined ? undefined : (JSON.parse(row.value) as T);
  }

  set<T>(namespace: string, key: string, value: T): void {
    const json = JSON.stringify(value);
    if (json === undefined)
      throw new TypeError(`Value for ${namespace}/${key} is not JSON-encodable`);
    this.setStmt.run(namespace, key, json, new Date().toISOString());
  }

  delete(namespace: string, key: string): boolean {
    return this.deleteStmt.run(namespace, key).changes > 0;
  }
}
