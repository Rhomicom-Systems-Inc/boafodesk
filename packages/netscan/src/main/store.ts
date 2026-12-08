import {
  scanHostSchema,
  type Migration,
  type SavedScan,
  type SavedScanSummary,
  type ScanHost,
  type SqlDatabase,
} from '@boafodesk/contracts';
import { parseIpv4 } from '../shared/ipv4';

/**
 * Tables owned by the netscan package. A saved scan keeps its alive hosts,
 * one row each, with the host as JSON: the shape is the contract's ScanHost
 * and is checked again on every read.
 */
export const netscanMigrations: readonly Migration[] = [
  {
    version: 1,
    name: 'saved scans',
    up(db) {
      db.exec(`
        CREATE TABLE netscan_scans (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          name TEXT NOT NULL,
          target TEXT NOT NULL,
          started_at INTEGER NOT NULL,
          host_count INTEGER NOT NULL
        );
        CREATE TABLE netscan_hosts (
          scan_id INTEGER NOT NULL,
          ip INTEGER NOT NULL,
          data TEXT NOT NULL,
          PRIMARY KEY (scan_id, ip)
        );
      `);
    },
  },
];

interface ScanRow {
  id: number;
  name: string;
  target: string;
  started_at: number;
  host_count: number;
}

const toSummary = (row: ScanRow): SavedScanSummary => ({
  id: row.id,
  name: row.name,
  target: row.target,
  startedAt: row.started_at,
  hostCount: row.host_count,
});

/** The value, or undefined for text that is not JSON (which the schema then rejects). */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

export interface NewSavedScan {
  readonly name: string;
  readonly target: string;
  readonly startedAt: number;
  /** Every host of the scan; only alive ones are stored. */
  readonly hosts: readonly ScanHost[];
}

/** Saved scans in the app's SQLite database. */
export class ScanStore {
  constructor(private readonly db: SqlDatabase) {}

  list(): SavedScanSummary[] {
    const rows = this.db
      .prepare('SELECT * FROM netscan_scans ORDER BY started_at DESC, id DESC LIMIT 10000')
      .all() as ScanRow[];
    return rows.map(toSummary);
  }

  summary(id: number): SavedScanSummary | null {
    const row = this.db.prepare('SELECT * FROM netscan_scans WHERE id = ?').get(id) as
      ScanRow | undefined;
    return row ? toSummary(row) : null;
  }

  get(id: number): SavedScan | null {
    const summary = this.summary(id);
    if (!summary) return null;
    const rows = this.db
      .prepare('SELECT data FROM netscan_hosts WHERE scan_id = ? ORDER BY ip')
      .all(id) as { data: string }[];
    const hosts: ScanHost[] = [];
    for (const row of rows) {
      const parsed = scanHostSchema.safeParse(parseJson(row.data));
      if (parsed.success) hosts.push(parsed.data);
      else console.error(`netscan: skipping an unreadable host of saved scan ${id}`);
    }
    return { id, name: summary.name, target: summary.target, startedAt: summary.startedAt, hosts };
  }

  save(scan: NewSavedScan): SavedScanSummary {
    const alive = scan.hosts.filter((host) => host.alive);
    const id = this.db.transaction(() => {
      const { lastInsertRowid } = this.db
        .prepare(
          'INSERT INTO netscan_scans (name, target, started_at, host_count) VALUES (?, ?, ?, ?)',
        )
        .run(scan.name, scan.target, scan.startedAt, alive.length);
      const scanId = Number(lastInsertRowid);
      const insert = this.db.prepare(
        'INSERT OR REPLACE INTO netscan_hosts (scan_id, ip, data) VALUES (?, ?, ?)',
      );
      for (const host of alive) {
        insert.run(scanId, parseIpv4(host.ip) ?? 0, JSON.stringify(scanHostSchema.parse(host)));
      }
      return scanId;
    });
    return this.summary(id) as SavedScanSummary;
  }

  rename(id: number, name: string): SavedScanSummary | null {
    this.db.prepare('UPDATE netscan_scans SET name = ? WHERE id = ?').run(name, id);
    return this.summary(id);
  }

  /** False when there was no such scan. */
  delete(id: number): boolean {
    return this.db.transaction(() => {
      this.db.prepare('DELETE FROM netscan_hosts WHERE scan_id = ?').run(id);
      return this.db.prepare('DELETE FROM netscan_scans WHERE id = ?').run(id).changes > 0;
    });
  }
}
