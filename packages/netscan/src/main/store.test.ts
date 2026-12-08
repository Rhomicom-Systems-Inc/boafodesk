import { afterEach, describe, expect, it, vi } from 'vitest';
import { ScanStore } from './store';
import { host, memoryDatabase } from './test-support';

let database: ReturnType<typeof memoryDatabase> | null = null;
const open = (): ScanStore => {
  database = memoryDatabase();
  return new ScanStore(database.db);
};

afterEach(() => {
  database?.close();
  database = null;
});

describe('ScanStore', () => {
  it('saves alive hosts and reads them back in address order', () => {
    const store = open();
    const summary = store.save({
      name: 'Office',
      target: '192.168.1.0/24',
      startedAt: 1000,
      hosts: [
        host('192.168.1.20', { openPorts: [{ port: 22, service: 'ssh' }] }),
        host('192.168.1.3'),
        host('192.168.1.4', { alive: false }),
      ],
    });
    expect(summary).toMatchObject({
      name: 'Office',
      target: '192.168.1.0/24',
      startedAt: 1000,
      hostCount: 2,
    });
    const saved = store.get(summary.id);
    expect(saved?.hosts.map((entry) => entry.ip)).toEqual(['192.168.1.3', '192.168.1.20']);
    expect(saved?.hosts[1]?.openPorts).toEqual([{ port: 22, service: 'ssh' }]);
  });

  it('lists newest first, renames and deletes', () => {
    const store = open();
    const first = store.save({ name: 'A', target: '10.0.0.1', startedAt: 1, hosts: [] });
    const second = store.save({
      name: 'B',
      target: '10.0.0.2',
      startedAt: 2,
      hosts: [host('10.0.0.2')],
    });
    expect(store.list().map((entry) => entry.id)).toEqual([second.id, first.id]);
    expect(store.rename(first.id, 'Renamed')?.name).toBe('Renamed');
    expect(store.rename(999, 'x')).toBeNull();
    expect(store.delete(second.id)).toBe(true);
    expect(store.delete(second.id)).toBe(false);
    expect(store.get(second.id)).toBeNull();
    expect(store.list().map((entry) => entry.name)).toEqual(['Renamed']);
  });

  it('skips stored rows that no longer match the host shape', () => {
    const store = open();
    const summary = store.save({
      name: 'A',
      target: '10.0.0.1',
      startedAt: 1,
      hosts: [host('10.0.0.1')],
    });
    database?.db
      .prepare('INSERT INTO netscan_hosts (scan_id, ip, data) VALUES (?, ?, ?)')
      .run(summary.id, 2, '{bad');
    database?.db
      .prepare('INSERT INTO netscan_hosts (scan_id, ip, data) VALUES (?, ?, ?)')
      .run(summary.id, 3, '{"ip":"x"}');
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(store.get(summary.id)?.hosts.map((entry) => entry.ip)).toEqual(['10.0.0.1']);
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockRestore();
  });
});
