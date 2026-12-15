import { describe, expect, it } from 'vitest';
import {
  addPingSample,
  emptyPingTotals,
  formatMs,
  PING_CHART_POINTS,
  pingStats,
  recentSamples,
} from './stats';

const totalsOf = (samples: (number | null)[]) => samples.reduce(addPingSample, emptyPingTotals);

describe('pingStats', () => {
  it('has no loss and no times before the first echo', () => {
    expect(pingStats(emptyPingTotals)).toEqual({
      sent: 0,
      received: 0,
      lossPercent: 0,
      minMs: null,
      avgMs: null,
      maxMs: null,
    });
  });

  it('counts, averages and finds the extremes of replies', () => {
    const stats = pingStats(totalsOf([10, 20, 30, 40]));
    expect(stats).toMatchObject({ sent: 4, received: 4, lossPercent: 0, minMs: 10, maxMs: 40 });
    expect(stats.avgMs).toBe(25);
  });

  it('leaves lost echoes out of the times and counts them in the loss', () => {
    const stats = pingStats(totalsOf([10, null, 30, null]));
    expect(stats).toMatchObject({ sent: 4, received: 2, lossPercent: 50, minMs: 10, maxMs: 30 });
    expect(stats.avgMs).toBe(20);
  });

  it('reports total loss with no times', () => {
    expect(pingStats(totalsOf([null, null, null]))).toEqual({
      sent: 3,
      received: 0,
      lossPercent: 100,
      minMs: null,
      avgMs: null,
      maxMs: null,
    });
  });

  it('does not change the totals it is given', () => {
    const before = totalsOf([5]);
    addPingSample(before, 9);
    expect(before.sent).toBe(1);
  });
});

describe('recentSamples', () => {
  it('keeps the newest samples, oldest first', () => {
    let samples: (number | null)[] = [];
    for (let i = 1; i <= PING_CHART_POINTS + 5; i += 1) samples = recentSamples(samples, i);
    expect(samples).toHaveLength(PING_CHART_POINTS);
    expect(samples[0]).toBe(6);
    expect(samples.at(-1)).toBe(PING_CHART_POINTS + 5);
  });

  it('keeps lost echoes as null', () => {
    expect(recentSamples([1], null)).toEqual([1, null]);
  });
});

describe('formatMs', () => {
  it.each([
    [0.42, '0.4'],
    [12.34, '12.3'],
    [99.96, '100.0'],
    [123.4, '123'],
  ])('%d', (value, text) => {
    expect(formatMs(value)).toBe(text);
  });
});
