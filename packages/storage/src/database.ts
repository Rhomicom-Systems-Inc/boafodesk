import Database from 'better-sqlite3';

export interface Storage {
  readonly db: Database.Database;
  close(): void;
}

/** Opens a SQLite database. Pass ':memory:' for an in-memory database (tests). */
export function openDatabase(filePath: string): Storage {
  const db = new Database(filePath);
  try {
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');
    db.pragma('synchronous = NORMAL');
  } catch (error) {
    db.close();
    throw error;
  }
  return {
    db,
    close: () => {
      if (db.open) db.close();
    },
  };
}
