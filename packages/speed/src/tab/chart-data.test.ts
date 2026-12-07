import { describe, expect, it } from 'vitest';
import { buildHistoryData, LiveBuffer, summarizeHistory } from './chart-data';
import { history } from './fake-api';

describe('buildHistoryData', () => {
  it('converts bps to Mbps, ms timestamps to seconds and keeps null gaps', () => {
    const data = buildHistoryData({
      ...history(2, 5000),
      downloadBps: [null, 50_000_000],
    });
    expect(data.x).toEqual([5, 3605]);
    expect(data.download).toEqual([null, 50]);
    expect(data.upload[0]).toBe(20);
    expect(data.latency[0]).toBe(10);
  });

  it('builds one year of hourly tests (about 9,000) quickly', () => {
    const input = history(9000);
    const started = performance.now();
    for (let i = 0; i < 5; i += 1) buildHistoryData(input);
    const perCall = (performance.now() - started) / 5;
    expect(perCall).toBeLessThan(50);
    const data = buildHistoryData(input);
    expect(data.x).toHaveLength(9000);
    expect(summarizeHistory(data).count).toBe(9000);
  });

  it('handles empty history', () => {
    const data = buildHistoryData(history(0));
    expect(data.x).toEqual([]);
    expect(summarizeHistory(data).download).toEqual({ latest: null, average: null });
  });
});

describe('summarizeHistory', () => {
  it('gives the latest value and the average of measured values', () => {
    const data = buildHistoryData({
      ...history(3),
      downloadBps: [10e6, null, 30e6],
      uploadBps: [null, null, null],
    });
    const summary = summarizeHistory(data);
    expect(summary.download).toEqual({ latest: 30, average: 20 });
    expect(summary.upload).toEqual({ latest: null, average: null });
  });
});

describe('LiveBuffer', () => {
  const sample = (t: number, rxBps = 1e6, txBps = 2e6) => ({ t, rxBps, txBps });

  it('trims samples older than 5 minutes', () => {
    const buffer = new LiveBuffer();
    const samples = Array.from({ length: 400 }, (_, i) => sample(1_000_000 + i * 1000));
    buffer.append(samples);
    const data = buffer.toData();
    expect(data.x).toHaveLength(301);
    expect(data.x[data.x.length - 1]! - data.x[0]!).toBe(300);
  });

  it('ignores samples that are not newer, so snapshot and events can overlap', () => {
    const buffer = new LiveBuffer();
    buffer.append([sample(1000), sample(2000)]);
    buffer.append([sample(2000), sample(1500), sample(3000)]);
    expect(buffer.length).toBe(3);
  });

  it('converts to Mbps and reports the latest', () => {
    const buffer = new LiveBuffer();
    expect(buffer.latest()).toBeNull();
    buffer.append([sample(1000, 8e6, 4e6)]);
    expect(buffer.latest()).toEqual({ rx: 8, tx: 4 });
    expect(buffer.toData()).toEqual({ x: [1], rx: [8], tx: [4] });
  });
});
