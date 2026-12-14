import { speedHistorySchema, speedResultSchema, type Migration } from '@boafodesk/contracts';
import { applyMigrations, createSqlDatabase, openDatabase } from '@boafodesk/storage';
import { afterEach, describe, expect, it } from 'vitest';
import { RETENTION_MS, SpeedStore, speedMigrations, type NewResult } from './store';
import { memoryDatabase } from './test-support';

const HOUR = 3_600_000;
const NOW = 1_800_000_000_000;

const result = (startedAt: number, networkId = 'net-a'): NewResult => ({
  startedAt,
  provider: 'cloudflare',
  networkId,
  trigger: 'scheduled',
  downloadBps: 100_000_000,
  uploadBps: 20_000_000,
  latencyMs: 10,
  jitterMs: 1,
  server: 'Accra',
  publicIp: null,
});

const seen = (id: string, at = NOW) => ({
  id,
  kind: 'wifi' as const,
  ssid: null,
  detectedMetered: null,
  at,
});

describe('SpeedStore', () => {
  let database: ReturnType<typeof memoryDatabase> | null = null;
  const open = (): SpeedStore => {
    database = memoryDatabase();
    return new SpeedStore(database.db);
  };
  afterEach(() => database?.close());

  it('keeps one salt per install', () => {
    const store = open();
    const salt = store.salt();
    expect(salt).toMatch(/^[0-9a-f]{64}$/);
    expect(store.salt()).toBe(salt);
  });

  it('stores results and returns them in the shape of the contract', () => {
    const store = open();
    const saved = store.addResult(result(NOW - HOUR));
    expect(speedResultSchema.parse(saved)).toEqual(saved);
    expect(store.results({ range: '24h', networkId: null }, NOW)).toEqual([saved]);
  });

  it('keeps the public IP in results and history', () => {
    const store = open();
    const saved = store.addResult({ ...result(NOW - HOUR), publicIp: '203.0.113.7' });
    expect(saved.publicIp).toBe('203.0.113.7');
    store.addResult(result(NOW - 30 * 60_000));
    expect(store.results({ range: '24h', networkId: null }, NOW).map((r) => r.publicIp)).toEqual([
      '203.0.113.7',
      null,
    ]);
    expect(store.history({ range: '24h', networkId: null }, NOW).publicIp).toEqual([
      '203.0.113.7',
      null,
    ]);
  });

  it('filters history by range and network, oldest first', () => {
    const store = open();
    store.addResult(result(NOW - 2 * HOUR, 'net-b'));
    store.addResult(result(NOW - 3 * HOUR));
    store.addResult(result(NOW - 30 * HOUR));
    store.addResult(result(NOW - HOUR));
    expect(store.history({ range: '24h', networkId: null }, NOW).startedAt).toEqual([
      NOW - 3 * HOUR,
      NOW - 2 * HOUR,
      NOW - HOUR,
    ]);
    expect(store.history({ range: '7d', networkId: 'net-a' }, NOW).startedAt).toEqual([
      NOW - 30 * HOUR,
      NOW - 3 * HOUR,
      NOW - HOUR,
    ]);
  });

  it('prunes results older than a year', () => {
    const store = open();
    store.addResult(result(NOW - RETENTION_MS - 1));
    store.addResult(result(NOW - RETENTION_MS + HOUR));
    expect(store.prune(NOW)).toBe(1);
    expect(store.results({ range: '1y', networkId: null }, NOW)).toHaveLength(1);
  });

  it('returns a year of hourly results as columns in well under 100 ms', () => {
    const store = open();
    const count = 9000;
    const networks = ['net-a', 'net-b', 'net-c'];
    // Spread over 365 days, as about one test an hour.
    const step = Math.floor(RETENTION_MS / count);
    const insert = (): void => {
      for (let i = 0; i < count; i += 1) {
        store.addResult(result(NOW - (count - i) * step, networks[i % 3]));
      }
    };
    // One transaction, as the app would never insert this many at once otherwise.
    database!.db.transaction(insert);

    store.history({ range: '1y', networkId: null }, NOW);
    const started = performance.now();
    const history = store.history({ range: '1y', networkId: null }, NOW);
    const elapsed = performance.now() - started;

    expect(history.id).toHaveLength(count);
    expect(speedHistorySchema.parse(history)).toEqual(history);
    const sorted = [...history.startedAt].sort((a, b) => a - b);
    expect(history.startedAt).toEqual(sorted);
    expect(Object.values(history).every((column) => column.length === count)).toBe(true);
    expect(elapsed).toBeLessThan(100);

    const filtered = store.history({ range: '1y', networkId: 'net-b' }, NOW);
    expect(filtered.id).toHaveLength(count / 3);
  });

  it('keeps a known SSID and reports changes to what the UI shows', () => {
    const store = open();
    expect(store.seeNetwork({ ...seen('n1'), ssid: 'Home' })).toBe(true);
    expect(store.seeNetwork(seen('n1', NOW + 1))).toBe(false);
    expect(store.network('n1')).toMatchObject({ detectedLabel: 'Home', lastSeenAt: NOW + 1 });
    expect(store.seeNetwork({ ...seen('n1'), detectedMetered: true })).toBe(true);
    expect(store.network('n1')?.detectedMetered).toBe(true);
  });

  it('renames, resets the name and marks metered', () => {
    const store = open();
    store.seeNetwork(seen('n1'));
    expect(store.updateNetwork('n1', { name: 'Office', metered: 'yes' })).toMatchObject({
      name: 'Office',
      metered: 'yes',
    });
    expect(store.updateNetwork('n1', { name: undefined })?.name).toBe('Office');
    expect(store.updateNetwork('n1', { name: null })?.name).toBeNull();
    expect(store.updateNetwork('missing', { name: 'x' })).toBeNull();
  });

  it('merges results into another network and refuses bad merges', () => {
    const store = open();
    store.seeNetwork(seen('old'));
    store.seeNetwork(seen('new'));
    store.addResult(result(NOW - HOUR, 'old'));
    store.addResult(result(NOW - 2 * HOUR, 'new'));
    expect(store.mergeNetworks('old', 'old')).toBe('same');
    expect(store.mergeNetworks('old', 'missing')).toBe('not-found');
    expect(store.mergeNetworks('old', 'new')).toBeNull();
    expect(store.network('old')).toBeNull();
    expect(store.history({ range: '24h', networkId: 'new' }, NOW).id).toHaveLength(2);
  });

  it('records consent once per provider', () => {
    const store = open();
    expect(store.hasConsent('mlab')).toBe(false);
    store.addConsent('mlab', NOW);
    store.addConsent('mlab', NOW + 1);
    expect(store.hasConsent('mlab')).toBe(true);
    expect(store.hasConsent('cloudflare')).toBe(false);
  });
});

describe('speed migrations', () => {
  it('adds an empty public IP to results stored before version 2', () => {
    const storage = openDatabase(':memory:');
    try {
      const only = (migrations: readonly Migration[]) =>
        new Map<string, readonly Migration[]>([['speed', migrations]]);
      applyMigrations(storage.db, only(speedMigrations.slice(0, 1)));
      storage.db
        .prepare(
          `INSERT INTO speed_results (started_at, provider, network_id, trigger, download_bps,
             upload_bps, latency_ms, jitter_ms, server)
           VALUES (?, 'cloudflare', 'net-a', 'manual', 1e8, 2e7, 10, 1, 'Accra')`,
        )
        .run(NOW - HOUR);
      applyMigrations(storage.db, only(speedMigrations));
      const store = new SpeedStore(createSqlDatabase(storage.db));
      const [old] = store.results({ range: '24h', networkId: null }, NOW);
      expect(old).toMatchObject({ server: 'Accra', publicIp: null });
      expect(speedResultSchema.parse(old)).toEqual(old);
    } finally {
      storage.close();
    }
  });
});
