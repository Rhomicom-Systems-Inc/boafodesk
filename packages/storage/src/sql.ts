import type Database from 'better-sqlite3';
import type { SqlDatabase, SqlValue } from '@boafodesk/contracts';

/** Wraps a better-sqlite3 database in the SqlDatabase contract other packages use. */
export function createSqlDatabase(db: Database.Database): SqlDatabase {
  return {
    exec: (sql) => {
      db.exec(sql);
    },
    prepare: (sql) => {
      const statement = db.prepare<SqlValue[]>(sql);
      return {
        run: (...params) => {
          const result = statement.run(...params);
          return { changes: result.changes, lastInsertRowid: result.lastInsertRowid };
        },
        get: (...params) => statement.get(...params),
        all: (...params) => statement.all(...params),
      };
    },
    transaction: (fn) => db.transaction(fn)(),
  };
}
