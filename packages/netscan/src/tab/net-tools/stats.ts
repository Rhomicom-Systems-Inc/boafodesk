/** How many round-trip times the ping chart shows. */
export const PING_CHART_POINTS = 60;

/** Running totals of a ping run. A fresh object is made for every echo. */
export interface PingTotals {
  readonly sent: number;
  readonly received: number;
  readonly sumMs: number;
  readonly minMs: number | null;
  readonly maxMs: number | null;
}

export interface PingStats {
  readonly sent: number;
  readonly received: number;
  readonly lossPercent: number;
  readonly minMs: number | null;
  readonly avgMs: number | null;
  readonly maxMs: number | null;
}

export const emptyPingTotals: PingTotals = {
  sent: 0,
  received: 0,
  sumMs: 0,
  minMs: null,
  maxMs: null,
};

/** Adds one echo. `rttMs` is null for an echo with no reply. */
export function addPingSample(totals: PingTotals, rttMs: number | null): PingTotals {
  if (rttMs === null) return { ...totals, sent: totals.sent + 1 };
  return {
    sent: totals.sent + 1,
    received: totals.received + 1,
    sumMs: totals.sumMs + rttMs,
    minMs: totals.minMs === null ? rttMs : Math.min(totals.minMs, rttMs),
    maxMs: totals.maxMs === null ? rttMs : Math.max(totals.maxMs, rttMs),
  };
}

export function pingStats(totals: PingTotals): PingStats {
  const { sent, received } = totals;
  return {
    sent,
    received,
    lossPercent: sent === 0 ? 0 : ((sent - received) / sent) * 100,
    minMs: totals.minMs,
    avgMs: received === 0 ? null : totals.sumMs / received,
    maxMs: totals.maxMs,
  };
}

/** The newest `limit` samples, oldest first. Does not change the list it is given. */
export function recentSamples(
  samples: readonly (number | null)[],
  rttMs: number | null,
  limit = PING_CHART_POINTS,
): (number | null)[] {
  return [...samples, rttMs].slice(-limit);
}

/** Milliseconds with one decimal below 100 and none above, e.g. "0.4" or "123". */
export function formatMs(ms: number): string {
  return ms < 100 ? ms.toFixed(1) : String(Math.round(ms));
}
