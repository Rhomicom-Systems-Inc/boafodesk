import type { LiveSample, SpeedHistory } from '@boafodesk/contracts';

/** Column data for uPlot: x in epoch seconds, one array per series, null for gaps. */
export interface HistoryChartData {
  readonly x: number[];
  readonly download: (number | null)[];
  readonly upload: (number | null)[];
  readonly latency: (number | null)[];
  /** Jitter and the public IP are not drawn but the test card reads them. */
  readonly jitter: (number | null)[];
  readonly publicIp: readonly (string | null)[];
  readonly id: readonly number[];
}

const toMbps = (bps: number | null): number | null => (bps === null ? null : bps / 1e6);

/**
 * Turns the columnar history into chart arrays in one pass per column, with no
 * per-point objects. About 9,000 results (one year of hourly tests) take
 * well under a millisecond.
 */
export function buildHistoryData(history: SpeedHistory): HistoryChartData {
  const n = history.startedAt.length;
  const x = new Array<number>(n);
  const download = new Array<number | null>(n);
  const upload = new Array<number | null>(n);
  const latency = new Array<number | null>(n);
  const jitter = new Array<number | null>(n);
  for (let i = 0; i < n; i += 1) {
    x[i] = (history.startedAt[i] ?? 0) / 1000;
    download[i] = toMbps(history.downloadBps[i] ?? null);
    upload[i] = toMbps(history.uploadBps[i] ?? null);
    latency[i] = history.latencyMs[i] ?? null;
    jitter[i] = history.jitterMs[i] ?? null;
  }
  return { x, download, upload, latency, jitter, publicIp: history.publicIp, id: history.id };
}

export interface SeriesSummary {
  readonly latest: number | null;
  readonly average: number | null;
}

export interface HistorySummary {
  readonly count: number;
  readonly download: SeriesSummary;
  readonly upload: SeriesSummary;
  readonly latency: SeriesSummary;
}

function summarize(values: readonly (number | null)[]): SeriesSummary {
  let sum = 0;
  let counted = 0;
  let latest: number | null = null;
  for (const value of values) {
    if (value === null) continue;
    sum += value;
    counted += 1;
    latest = value;
  }
  return { latest, average: counted === 0 ? null : sum / counted };
}

/** Latest and average values for the screen reader summary. Download and upload are in Mbps. */
export function summarizeHistory(data: HistoryChartData): HistorySummary {
  return {
    count: data.x.length,
    download: summarize(data.download),
    upload: summarize(data.upload),
    latency: summarize(data.latency),
  };
}

/** How much live traffic the chart keeps. */
export const LIVE_WINDOW_MS = 5 * 60 * 1000;

/**
 * The last 5 minutes of one-second samples. Samples older than the newest by
 * more than the window are dropped, and samples that are not newer than the
 * last one are ignored, so the subscribe snapshot and live events can overlap.
 */
export class LiveBuffer {
  private t: number[] = [];
  private rx: number[] = [];
  private tx: number[] = [];

  constructor(private readonly windowMs: number = LIVE_WINDOW_MS) {}

  get length(): number {
    return this.t.length;
  }

  append(samples: readonly LiveSample[]): void {
    for (const sample of samples) {
      const last = this.t[this.t.length - 1];
      if (last !== undefined && sample.t <= last) continue;
      this.t.push(sample.t);
      this.rx.push(sample.rxBps / 1e6);
      this.tx.push(sample.txBps / 1e6);
    }
    this.trim();
  }

  private trim(): void {
    const newest = this.t[this.t.length - 1];
    if (newest === undefined) return;
    const oldest = newest - this.windowMs;
    let drop = 0;
    while (drop < this.t.length && (this.t[drop] ?? 0) < oldest) drop += 1;
    if (drop === 0) return;
    this.t = this.t.slice(drop);
    this.rx = this.rx.slice(drop);
    this.tx = this.tx.slice(drop);
  }

  /** x in epoch seconds, receive and send in Mbps. */
  toData(): { x: number[]; rx: number[]; tx: number[] } {
    return { x: this.t.map((value) => value / 1000), rx: [...this.rx], tx: [...this.tx] };
  }

  /** Latest receive and send in Mbps, or null when empty. */
  latest(): { rx: number; tx: number } | null {
    const i = this.t.length - 1;
    if (i < 0) return null;
    return { rx: this.rx[i] ?? 0, tx: this.tx[i] ?? 0 };
  }
}
