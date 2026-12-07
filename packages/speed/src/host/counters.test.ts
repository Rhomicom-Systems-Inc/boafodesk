import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  isVirtualInterface,
  linuxCounterReader,
  macCounterReader,
  parseNetstatIbn,
  parseProcNetDev,
  parseWindowsAdapterStats,
  RateMeter,
  windowsCounterReader,
  WINDOWS_COUNTER_SCRIPT,
} from './counters';

const fixture = (name: string): string =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

describe('counter parsers', () => {
  it('reads /proc/net/dev, including names glued to the first number', () => {
    const counters = parseProcNetDev(fixture('proc-net-dev.txt'));
    expect(counters.map((entry) => entry.name)).toEqual([
      'lo',
      'enp3s0',
      'wlp2s0',
      'docker0',
      'veth4c1a2f0',
    ]);
    expect(counters[2]).toEqual({ name: 'wlp2s0', rxBytes: 12884901888, txBytes: 734003200 });
  });

  it('reads the Link# rows of netstat -ibn and skips interfaces that are down', () => {
    const counters = parseNetstatIbn(fixture('netstat-ibn.txt'));
    const names = counters.map((entry) => entry.name);
    expect(names).not.toContain('gif0*');
    expect(names.filter((name) => name === 'en0')).toHaveLength(1);
    expect(counters.find((entry) => entry.name === 'en0')).toEqual({
      name: 'en0',
      rxBytes: 39786066142,
      txBytes: 7620696229,
    });
    // utun0 has no Address column; its byte columns are still found.
    expect(counters.find((entry) => entry.name === 'utun0')).toEqual({
      name: 'utun0',
      rxBytes: 0,
      txBytes: 100,
    });
  });

  it('reads the Windows adapter JSON as an array or a single object', () => {
    expect(parseWindowsAdapterStats(fixture('windows-stats.json'))).toHaveLength(2);
    expect(
      parseWindowsAdapterStats('{"Name":"Ethernet","ReceivedBytes":10,"SentBytes":20}'),
    ).toEqual([{ name: 'Ethernet', rxBytes: 10, txBytes: 20 }]);
    expect(parseWindowsAdapterStats('')).toEqual([]);
  });

  it('treats loopback, tunnels, bridges and container links as virtual', () => {
    for (const name of ['lo', 'lo0', 'utun3', 'awdl0', 'llw0', 'bridge0', 'docker0', 'veth1a']) {
      expect(isVirtualInterface(name)).toBe(true);
    }
    for (const name of ['en0', 'eth0', 'wlp2s0', 'enp3s0', 'Wi-Fi', 'Ethernet 2']) {
      expect(isVirtualInterface(name)).toBe(false);
    }
  });
});

describe('counter readers', () => {
  it('keeps only physical interfaces on Linux', async () => {
    const reader = linuxCounterReader(async (path) => {
      expect(path).toBe('/proc/net/dev');
      return fixture('proc-net-dev.txt');
    });
    expect((await reader.read()).map((entry) => entry.name)).toEqual(['enp3s0', 'wlp2s0']);
  });

  it('runs netstat with fixed arguments on macOS', async () => {
    const calls: [string, readonly string[]][] = [];
    const reader = macCounterReader(async (file, args) => {
      calls.push([file, args]);
      return fixture('netstat-ibn.txt');
    });
    expect((await reader.read()).map((entry) => entry.name)).toEqual(['en1', 'en0', 'en7']);
    expect(calls).toEqual([['netstat', ['-ibn']]]);
  });

  it('asks the PowerShell session on Windows', async () => {
    const scripts: string[] = [];
    const reader = windowsCounterReader({
      run: async (script) => {
        scripts.push(script);
        return fixture('windows-stats.json');
      },
      dispose: () => undefined,
    });
    expect(await reader.read()).toHaveLength(2);
    expect(scripts).toEqual([WINDOWS_COUNTER_SCRIPT]);
  });
});

describe('RateMeter', () => {
  const at = (rx: number, tx: number, name = 'en0') => [{ name, rxBytes: rx, txBytes: tx }];

  it('needs a baseline, then reports bits per second over the real interval', () => {
    const meter = new RateMeter();
    expect(meter.update(at(1000, 500), 10_000)).toBeNull();
    expect(meter.update(at(126_000, 13_000), 12_000)).toEqual({
      t: 12_000,
      rxBps: 500_000,
      txBps: 50_000,
    });
  });

  it('counts a counter reset or wrap as zero for that interval', () => {
    const meter = new RateMeter();
    meter.update(at(1_000_000, 1_000_000), 0);
    expect(meter.update(at(10, 20), 1000)).toEqual({ t: 1000, rxBps: 0, txBps: 0 });
    expect(meter.update(at(135, 20), 2000)).toEqual({ t: 2000, rxBps: 1000, txBps: 0 });
  });

  it('sums interfaces and ignores one that just appeared', () => {
    const meter = new RateMeter();
    meter.update(at(0, 0), 0);
    const sample = meter.update(
      [
        { name: 'en0', rxBytes: 100, txBytes: 0 },
        { name: 'en7', rxBytes: 5_000_000, txBytes: 0 },
      ],
      1000,
    );
    expect(sample?.rxBps).toBe(800);
  });
});
