import { describe, expect, it } from 'vitest';
import { openDatabase } from './database';
import { createSqlDatabase } from './sql';

describe('createSqlDatabase', () => {
  it('runs statements and returns rows as objects', () => {
    const storage = openDatabase(':memory:');
    const db = createSqlDatabase(storage.db);
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)');
    const insert = db.prepare('INSERT INTO t (name) VALUES (?)');
    expect(insert.run('a')).toEqual({ changes: 1, lastInsertRowid: 1 });
    insert.run(null);
    expect(db.prepare('SELECT name FROM t WHERE id = ?').get(1)).toEqual({ name: 'a' });
    expect(db.prepare('SELECT id, name FROM t ORDER BY id').all()).toEqual([
      { id: 1, name: 'a' },
      { id: 2, name: null },
    ]);
    storage.close();
  });

  it('rolls a transaction back when it throws', () => {
    const storage = openDatabase(':memory:');
    const db = createSqlDatabase(storage.db);
    db.exec('CREATE TABLE t (id INTEGER PRIMARY KEY)');
    expect(() =>
      db.transaction(() => {
        db.prepare('INSERT INTO t (id) VALUES (1)').run();
        throw new Error('stop');
      }),
    ).toThrow('stop');
    expect(db.prepare('SELECT COUNT(*) AS n FROM t').get()).toEqual({ n: 0 });
    expect(db.transaction(() => db.prepare('INSERT INTO t (id) VALUES (2)').run().changes)).toBe(1);
    storage.close();
  });
});
