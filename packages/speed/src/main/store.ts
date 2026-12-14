import { randomBytes } from 'node:crypto';
import {
  meteredModeSchema,
  networkKindSchema,
  speedProviderIdSchema,
  speedTriggerSchema,
  type HistoryQuery,
  type HistoryRange,
  type MeteredMode,
  type Migration,
  type NetworkKind,
  type SpeedHistory,
  type SpeedNetwork,
  type SpeedProviderId,
  type SpeedResult,
  type SqlDatabase,
} from '@boafodesk/contracts';

const DAY_MS = 86_400_000;

/** Results older than this are deleted. */
export const RETENTION_MS = 365 * DAY_MS;

export const RANGE_MS: Readonly<Record<HistoryRange, number>> = {
  '24h': DAY_MS,
  '7d': 7 * DAY_MS,
  '30d': 30 * DAY_MS,
  '1y': 365 * DAY_MS,
};

/** Network id for results taken with no identifiable gateway. */
export const UNKNOWN_NETWORK_ID = 'unknown';

/**
 * Tables owned by the speed package. Results point at networks by id only:
 * merging moves results, and "unknown" may collect results before its row
 * exists. detected_label holds the SSID or ''; the UI names the kind
 * ("Wi-Fi", "Ethernet") in the user's language when it is empty.
 */
export const speedMigrations: readonly Migration[] = [
  {
    version: 1,
    name: 'speed tables',
    up(db) {
      db.exec(`
        CREATE TABLE speed_meta (
          key TEXT PRIMARY KEY,
          value TEXT NOT NULL
        );
        CREATE TABLE speed_consent (
          provider TEXT PRIMARY KEY,
          accepted_at INTEGER NOT NULL
        );
        CREATE TABLE speed_networks (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          name TEXT,
          detected_label TEXT NOT NULL DEFAULT '',
          metered TEXT NOT NULL DEFAULT 'auto',
          detected_metered INTEGER,
          last_seen_at INTEGER NOT NULL
        );
        CREATE TABLE speed_results (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          started_at INTEGER NOT NULL,
          provider TEXT NOT NULL,
          network_id TEXT NOT NULL,
          trigger TEXT NOT NULL,
          download_bps REAL,
          upload_bps REAL,
          latency_ms REAL,
          jitter_ms REAL,
          server TEXT
        );
        CREATE INDEX speed_results_started_at ON speed_results (started_at);
        CREATE INDEX speed_results_network ON speed_results (network_id, started_at);
      `);
    },
  },
  {
    version: 2,
    name: 'speed result public ip',
    up(db) {
      // Null for older results and whenever speed.recordPublicIp is off.
      db.exec('ALTER TABLE speed_results ADD COLUMN public_ip TEXT');
    },
  },
];

export type NewResult = Omit<SpeedResult, 'id'>;

interface ResultRow {
  id: number;
  started_at: number;
  provider: string;
  network_id: string;
  trigger: string;
  download_bps: number | null;
  upload_bps: number | null;
  latency_ms: number | null;
  jitter_ms: number | null;
  server: string | null;
  public_ip: string | null;
}

interface NetworkRow {
  id: string;
  kind: string;
  name: string | null;
  detected_label: string;
  metered: string;
  detected_metered: number | null;
  last_seen_at: number;
}

/** What a probe says about a network, already reduced to its id. */
export interface SeenNetwork {
  readonly id: string;
  readonly kind: NetworkKind;
  /** The SSID, or null when the OS did not give one. */
  readonly ssid: string | null;
  readonly detectedMetered: boolean | null;
  readonly at: number;
}

export type MergeError = 'same' | 'not-found';

const RESULT_COLUMNS =
  'id, started_at, provider, network_id, trigger, download_bps, upload_bps, latency_ms, jitter_ms, server, public_ip';

const toNetwork = (row: NetworkRow): SpeedNetwork => ({
  id: row.id,
  kind: networkKindSchema.catch('unknown').parse(row.kind),
  name: row.name,
  detectedLabel: row.detected_label,
  metered: meteredModeSchema.catch('auto').parse(row.metered),
  detectedMetered: row.detected_metered === null ? null : row.detected_metered === 1,
  lastSeenAt: row.last_seen_at,
});

const toResult = (row: ResultRow): SpeedResult => ({
  id: row.id,
  startedAt: row.started_at,
  provider: speedProviderIdSchema.parse(row.provider),
  networkId: row.network_id,
  trigger: speedTriggerSchema.parse(row.trigger),
  downloadBps: row.download_bps,
  uploadBps: row.upload_bps,
  latencyMs: row.latency_ms,
  jitterMs: row.jitter_ms,
  server: row.server,
  publicIp: row.public_ip,
});

/** Results, networks, consent and the install salt, in the app's SQLite database. */
export class SpeedStore {
  constructor(private readonly db: SqlDatabase) {}

  /** The random per-install salt for network ids, created on first use. */
  salt(): string {
    const row = this.db.prepare("SELECT value FROM speed_meta WHERE key = 'salt'").get() as
      { value: string } | undefined;
    if (row) return row.value;
    const value = randomBytes(32).toString('hex');
    this.db.prepare("INSERT INTO speed_meta (key, value) VALUES ('salt', ?)").run(value);
    return value;
  }

  hasConsent(provider: SpeedProviderId): boolean {
    return (
      this.db.prepare('SELECT 1 FROM speed_consent WHERE provider = ?').get(provider) !== undefined
    );
  }

  addConsent(provider: SpeedProviderId, at: number): void {
    this.db
      .prepare('INSERT OR IGNORE INTO speed_consent (provider, accepted_at) VALUES (?, ?)')
      .run(provider, at);
  }

  addResult(result: NewResult): SpeedResult {
    const { lastInsertRowid } = this.db
      .prepare(
        `INSERT INTO speed_results (started_at, provider, network_id, trigger, download_bps,
           upload_bps, latency_ms, jitter_ms, server, public_ip)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        result.startedAt,
        result.provider,
        result.networkId,
        result.trigger,
        result.downloadBps,
        result.uploadBps,
        result.latencyMs,
        result.jitterMs,
        result.server,
        result.publicIp,
      );
    return { id: Number(lastInsertRowid), ...result };
  }

  /** Deletes results older than the retention period. Returns how many went. */
  prune(now: number): number {
    return this.db.prepare('DELETE FROM speed_results WHERE started_at < ?').run(now - RETENTION_MS)
      .changes;
  }

  /** Results of the range ending at `now`, oldest first. */
  results(query: HistoryQuery, now: number): SpeedResult[] {
    return this.resultRows(query, now).map(toResult);
  }

  /** History as columns, oldest first. Builds the arrays straight from the rows. */
  history(query: HistoryQuery, now: number): SpeedHistory {
    const rows = this.resultRows(query, now);
    const history: SpeedHistory = {
      id: new Array<number>(rows.length),
      startedAt: new Array<number>(rows.length),
      provider: new Array<SpeedProviderId>(rows.length),
      networkId: new Array<string>(rows.length),
      trigger: new Array<SpeedResult['trigger']>(rows.length),
      downloadBps: new Array<number | null>(rows.length),
      uploadBps: new Array<number | null>(rows.length),
      latencyMs: new Array<number | null>(rows.length),
      jitterMs: new Array<number | null>(rows.length),
      server: new Array<string | null>(rows.length),
      publicIp: new Array<string | null>(rows.length),
    };
    rows.forEach((row, index) => {
      history.id[index] = row.id;
      history.startedAt[index] = row.started_at;
      // Written by this module only, so the stored values are already valid ids.
      history.provider[index] = row.provider as SpeedProviderId;
      history.networkId[index] = row.network_id;
      history.trigger[index] = row.trigger as SpeedResult['trigger'];
      history.downloadBps[index] = row.download_bps;
      history.uploadBps[index] = row.upload_bps;
      history.latencyMs[index] = row.latency_ms;
      history.jitterMs[index] = row.jitter_ms;
      history.server[index] = row.server;
      history.publicIp[index] = row.public_ip;
    });
    return history;
  }

  networks(): SpeedNetwork[] {
    const rows = this.db
      .prepare('SELECT * FROM speed_networks ORDER BY last_seen_at DESC, id')
      .all() as NetworkRow[];
    return rows.map(toNetwork);
  }

  network(id: string): SpeedNetwork | null {
    const row = this.db.prepare('SELECT * FROM speed_networks WHERE id = ?').get(id) as
      NetworkRow | undefined;
    return row ? toNetwork(row) : null;
  }

  /**
   * Records a probe. Keeps a known SSID when a later probe has none (macOS
   * hides it at times). Returns true when something the UI shows changed.
   */
  seeNetwork(seen: SeenNetwork): boolean {
    const before = this.network(seen.id);
    const label = seen.ssid ?? before?.detectedLabel ?? '';
    const detected = seen.detectedMetered === null ? null : seen.detectedMetered ? 1 : 0;
    this.db
      .prepare(
        `INSERT INTO speed_networks (id, kind, detected_label, detected_metered, last_seen_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET kind = excluded.kind,
           detected_label = excluded.detected_label,
           detected_metered = excluded.detected_metered,
           last_seen_at = excluded.last_seen_at`,
      )
      .run(seen.id, seen.kind, label, detected, seen.at);
    return (
      before === null ||
      before.kind !== seen.kind ||
      before.detectedLabel !== label ||
      before.detectedMetered !== seen.detectedMetered
    );
  }

  /** name: undefined keeps it, null clears it. Null when the network does not exist. */
  updateNetwork(
    id: string,
    change: { name?: string | null | undefined; metered?: MeteredMode | undefined },
  ): SpeedNetwork | null {
    if (!this.network(id)) return null;
    if (change.name !== undefined) {
      this.db.prepare('UPDATE speed_networks SET name = ? WHERE id = ?').run(change.name, id);
    }
    if (change.metered !== undefined) {
      this.db.prepare('UPDATE speed_networks SET metered = ? WHERE id = ?').run(change.metered, id);
    }
    return this.network(id);
  }

  /** Moves every result of `from` to `into` and deletes `from`. */
  mergeNetworks(from: string, into: string): MergeError | null {
    if (from === into) return 'same';
    if (!this.network(from) || !this.network(into)) return 'not-found';
    this.db.transaction(() => {
      this.db
        .prepare('UPDATE speed_results SET network_id = ? WHERE network_id = ?')
        .run(into, from);
      this.db.prepare('DELETE FROM speed_networks WHERE id = ?').run(from);
    });
    return null;
  }

  private resultRows(query: HistoryQuery, now: number): ResultRow[] {
    const since = now - RANGE_MS[query.range];
    if (query.networkId === null) {
      return this.db
        .prepare(
          `SELECT ${RESULT_COLUMNS} FROM speed_results WHERE started_at >= ? AND started_at <= ?
           ORDER BY started_at, id`,
        )
        .all(since, now) as ResultRow[];
    }
    return this.db
      .prepare(
        `SELECT ${RESULT_COLUMNS} FROM speed_results
         WHERE network_id = ? AND started_at >= ? AND started_at <= ? ORDER BY started_at, id`,
      )
      .all(query.networkId, since, now) as ResultRow[];
  }
}
