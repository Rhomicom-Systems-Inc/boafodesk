import type Database from 'better-sqlite3';
import type { Migration } from '@boafodesk/contracts';

export class MigrationError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'MigrationError';
  }
}

function validate(owner: string, migrations: readonly Migration[]): void {
  migrations.forEach((migration, index) => {
    const expected = index + 1;
    if (migration.version !== expected) {
      const problem = migration.version < expected ? 'duplicate or out of order' : 'a gap';
      throw new MigrationError(
        `Invalid migrations for "${owner}": expected version ${expected} at position ${index + 1} but found ${migration.version} (${problem}). Versions must start at 1 and increase by 1.`,
      );
    }
  });
}

/**
 * Applies pending migrations for every owner, in sorted owner order. Each migration runs in its
 * own transaction. A failure stops the run, rolls back that migration and keeps earlier ones.
 */
export function applyMigrations(
  db: Database.Database,
  all: ReadonlyMap<string, readonly Migration[]>,
): void {
  const owners = [...all.keys()].sort();
  for (const owner of owners) validate(owner, all.get(owner) ?? []);

  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    owner TEXT NOT NULL,
    version INTEGER NOT NULL,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL,
    PRIMARY KEY (owner, version)
  )`);

  const current = db.prepare(
    'SELECT MAX(version) AS version FROM schema_migrations WHERE owner = ?',
  );
  for (const owner of owners) {
    const known = (all.get(owner) ?? []).length;
    const row = current.get(owner) as { version: number | null };
    if ((row.version ?? 0) > known) {
      throw new MigrationError(
        `The database has "${owner}" at version ${row.version} but this app only knows version ${known}. It was probably written by a newer version of Boafodesk.`,
      );
    }
  }

  const record = db.prepare(
    'INSERT INTO schema_migrations (owner, version, name, applied_at) VALUES (?, ?, ?, ?)',
  );
  for (const owner of owners) {
    const applied = (current.get(owner) as { version: number | null }).version ?? 0;
    for (const migration of (all.get(owner) ?? []).slice(applied)) {
      try {
        db.transaction(() => {
          migration.up(db);
          record.run(owner, migration.version, migration.name, new Date().toISOString());
        })();
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        throw new MigrationError(
          `Migration failed for "${owner}" at version ${migration.version} (${migration.name}): ${reason}`,
          { cause: error },
        );
      }
    }
  }
}
