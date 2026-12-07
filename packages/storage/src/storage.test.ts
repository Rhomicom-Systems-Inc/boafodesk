import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Migration } from '@kentedesk/contracts';
import { applyMigrations, KvStore, MigrationError, openDatabase, storageMigrations } from './index';
import { initStorage } from './main';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDb(): string {
  const dir = mkdtempSync(join(tmpdir(), 'kentedesk-storage-'));
  dirs.push(dir);
  return join(dir, 'test.db');
}

const create = (version: number, table: string): Migration => ({
  version,
  name: `create ${table}`,
  up: (db) => db.exec(`CREATE TABLE ${table} (id INTEGER)`),
});

function rows(db: ReturnType<typeof openDatabase>['db']): Array<[string, number]> {
  return (
    db
      .prepare('SELECT owner, version FROM schema_migrations ORDER BY owner, version')
      .all() as Array<{
      owner: string;
      version: number;
    }>
  ).map((r) => [r.owner, r.version]);
}

describe('openDatabase', () => {
  it('sets pragmas and works in memory', () => {
    const { db, close } = openDatabase(':memory:');
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(db.pragma('busy_timeout', { simple: true })).toBe(5000);
    expect(db.pragma('synchronous', { simple: true })).toBe(1);
    close();
    close();
  });

  it('uses WAL on a file database', () => {
    const storage = openDatabase(tempDb());
    expect(storage.db.pragma('journal_mode', { simple: true })).toBe('wal');
    storage.close();
  });
});

describe('applyMigrations', () => {
  it('applies fresh and is idempotent', () => {
    const { db } = openDatabase(':memory:');
    const all = new Map([['a', [create(1, 'a1'), create(2, 'a2')]]]);
    applyMigrations(db, all);
    applyMigrations(db, all);
    expect(rows(db)).toEqual([
      ['a', 1],
      ['a', 2],
    ]);
  });

  it('applies only new migrations on a later run', () => {
    const { db } = openDatabase(':memory:');
    applyMigrations(db, new Map([['a', [create(1, 'a1')]]]));
    applyMigrations(db, new Map([['a', [create(1, 'a1'), create(2, 'a2')]]]));
    expect(rows(db)).toEqual([
      ['a', 1],
      ['a', 2],
    ]);
  });

  it('rolls back a failed migration and keeps earlier ones', () => {
    const { db } = openDatabase(':memory:');
    const failing: Migration = {
      version: 2,
      name: 'broken',
      up: (d) => {
        d.exec('CREATE TABLE half (id INTEGER)');
        throw new Error('boom');
      },
    };
    const all = new Map([['a', [create(1, 'a1'), failing, create(3, 'a3')]]]);
    expect(() => applyMigrations(db, all)).toThrow(/"a" at version 2.*boom/);
    expect(rows(db)).toEqual([['a', 1]]);
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE name = 'half'").all();
    expect(tables).toHaveLength(0);
  });

  it.each([
    ['not starting at 1', [create(2, 'x')]],
    ['a gap', [create(1, 'x'), create(3, 'y')]],
    ['a duplicate', [create(1, 'x'), create(1, 'y')]],
    ['out of order', [create(2, 'x'), create(1, 'y')]],
  ])('rejects %s', (_label, list) => {
    const { db } = openDatabase(':memory:');
    expect(() => applyMigrations(db, new Map([['bad', list]]))).toThrow(MigrationError);
    expect(() => applyMigrations(db, new Map([['bad', list]]))).toThrow(/"bad"/);
  });

  it('refuses a database newer than the code', () => {
    const { db } = openDatabase(':memory:');
    applyMigrations(db, new Map([['a', [create(1, 'a1'), create(2, 'a2')]]]));
    expect(() => applyMigrations(db, new Map([['a', [create(1, 'a1')]]]))).toThrow(
      /"a" at version 2.*only knows version 1/,
    );
  });

  it('handles several owners in sorted order', () => {
    const { db } = openDatabase(':memory:');
    const order: string[] = [];
    const track = (owner: string): Migration => ({
      version: 1,
      name: owner,
      up: () => order.push(owner),
    });
    applyMigrations(
      db,
      new Map([
        ['zeta', [track('zeta')]],
        ['alpha', [track('alpha')]],
      ]),
    );
    expect(order).toEqual(['alpha', 'zeta']);
    expect(rows(db)).toEqual([
      ['alpha', 1],
      ['zeta', 1],
    ]);
  });
});

describe('KvStore', () => {
  it('round-trips JSON values per namespace', () => {
    const { db } = openDatabase(':memory:');
    applyMigrations(db, new Map([['storage', storageMigrations]]));
    const kv = new KvStore(db);
    expect(kv.get('s', 'k')).toBeUndefined();
    kv.set('s', 'k', { a: [1, 2], b: 'x' });
    kv.set('t', 'k', 5);
    expect(kv.get('s', 'k')).toEqual({ a: [1, 2], b: 'x' });
    kv.set('s', 'k', null);
    expect(kv.get('s', 'k')).toBeNull();
    expect(kv.get('t', 'k')).toBe(5);
    expect(kv.delete('s', 'k')).toBe(true);
    expect(kv.delete('s', 'k')).toBe(false);
    expect(kv.get('s', 'k')).toBeUndefined();
    expect(() => kv.set('s', 'u', undefined)).toThrow(TypeError);
  });
});

describe('initStorage', () => {
  it('migrates with storage plus registered owners and closes on shutdown', () => {
    const listeners: Array<() => void> = [];
    const host = {
      migrations: new Map([['other', [create(1, 'o1')]]]),
      onShutdown: (l: () => void) => listeners.push(l),
    };
    const storage = initStorage(host, tempDb(), () => {
      throw new Error('unexpected');
    });
    expect(storage).toBeDefined();
    expect(rows(storage!.db)).toEqual([
      ['other', 1],
      ['storage', 1],
    ]);
    listeners.forEach((l) => l());
    expect(storage!.db.open).toBe(false);
  });

  it('reports failure through onFatal and returns undefined', () => {
    const messages: string[] = [];
    const host = {
      migrations: new Map([['bad', [create(2, 'x')]]]),
      onShutdown: () => undefined,
    };
    expect(initStorage(host, ':memory:', (m) => messages.push(m))).toBeUndefined();
    expect(messages[0]).toMatch(/could not open its database/);
  });

  it('refuses a module that registers the reserved storage owner', () => {
    const messages: string[] = [];
    const host = {
      migrations: new Map([['storage', [create(1, 'x')]]]),
      onShutdown: () => undefined,
    };
    expect(initStorage(host, ':memory:', (m) => messages.push(m))).toBeUndefined();
    expect(messages[0]).toMatch(/reserved/);
  });
});
