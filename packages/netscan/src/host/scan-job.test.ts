import { describe, expect, it, vi } from 'vitest';
import { parseIpv4 } from '../shared/ipv4';
import type { NameLookup } from './names';
import type { FoundHost, ScanJob } from './protocol';
import { runScan, type ScanProbes } from './scan-job';
import type { ConnectOutcome } from './tcp';

const ip = (text: string): number => parseIpv4(text) as number;

function job(change: Partial<ScanJob> = {}): ScanJob {
  return {
    addresses: [ip('192.168.1.1'), ip('192.168.1.2'), ip('192.168.1.3')],
    ports: [],
    resolveNames: false,
    maxConcurrency: 8,
    maxRatePerSecond: 1000,
    maxPortProbes: 1_000_000,
    linkSubnets: [{ network: ip('192.168.1.0'), prefix: 24 }],
    gateway: ip('192.168.1.1'),
    ...change,
  };
}

function probes(change: Partial<ScanProbes> = {}): ScanProbes {
  return {
    ping: async (address) => ({ alive: address === ip('192.168.1.1'), rttMs: 1.5 }),
    connect: async () => ({ outcome: 'silent', rttMs: 1000 }),
    reverseDns: () => async () => null,
    mdns: async () => null,
    netbios: async () => null,
    neighbors: async () => new Map([[ip('192.168.1.1'), 'a0:04:6b:0c:1d:e2']]),
    ...change,
  };
}

interface Recorded {
  hosts: Map<number, FoundHost>;
  progress: { phase: string; done: number; total: number; permissionDenied: boolean }[];
}

function recorder(): Recorded & { report: Parameters<typeof runScan>[3] } {
  const hosts = new Map<number, FoundHost>();
  const progress: Recorded['progress'] = [];
  return {
    hosts,
    progress,
    report: {
      progress: (phase, done, total, permissionDenied) =>
        progress.push({ phase, done, total, permissionDenied }),
      host: (host) => hosts.set(host.ip, host),
    },
  };
}

describe('runScan', () => {
  it('finds hosts by ping or TCP and adds MACs from the neighbor table', async () => {
    const connect = vi.fn(async (address: number, port: number) => ({
      outcome: (address === ip('192.168.1.3') && port === 443
        ? 'refused'
        : 'silent') as ConnectOutcome,
      rttMs: 4,
    }));
    const rec = recorder();
    const outcome = await runScan(
      job(),
      probes({ connect }),
      new AbortController().signal,
      rec.report,
    );
    expect(outcome).toBe('done');
    expect([...rec.hosts.keys()].sort()).toEqual([ip('192.168.1.1'), ip('192.168.1.3')]);
    expect(rec.hosts.get(ip('192.168.1.1'))).toMatchObject({
      rttMs: 1.5,
      mac: 'a0:04:6b:0c:1d:e2',
    });
    expect(rec.hosts.get(ip('192.168.1.3'))).toMatchObject({
      rttMs: 4,
      mac: null,
      openPorts: null,
    });
    // Host .2 tried every discovery port, .3 stopped at the one that answered.
    const ports = (address: string): number[] =>
      connect.mock.calls.filter(([a]) => a === ip(address)).map(([, p]) => p);
    expect(ports('192.168.1.2')).toEqual([80, 443, 22, 445, 3389]);
    expect(ports('192.168.1.3')).toEqual([80, 443]);
    expect(rec.progress.at(-1)).toEqual({
      phase: 'discovery',
      done: 3,
      total: 3,
      permissionDenied: false,
    });
  });

  it('falls back to TCP for the rest of the scan when ping cannot start', async () => {
    const ping = vi.fn(async () => {
      throw Object.assign(new Error('spawn EACCES'), { code: 'EACCES' });
    });
    const connect = vi.fn(async () => ({ outcome: 'open' as ConnectOutcome, rttMs: 2 }));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const rec = recorder();
    await runScan(
      job({ maxConcurrency: 1 }),
      probes({ ping, connect }),
      new AbortController().signal,
      rec.report,
    );
    spy.mockRestore();
    expect(ping).toHaveBeenCalledTimes(1);
    expect(rec.hosts.size).toBe(3);
  });

  it('reports permissionDenied when every local probe is denied', async () => {
    const rec = recorder();
    await runScan(
      job(),
      probes({ ping: null, connect: async () => ({ outcome: 'denied', rttMs: 0 }) }),
      new AbortController().signal,
      rec.report,
    );
    expect(rec.hosts.size).toBe(0);
    expect(rec.progress.at(-1)?.permissionDenied).toBe(true);
  });

  it('does not report permissionDenied when some probes time out or the target is remote', async () => {
    const mixed = recorder();
    await runScan(
      job(),
      probes({
        ping: null,
        connect: async (address) => ({
          outcome: address === ip('192.168.1.2') ? 'silent' : 'denied',
          rttMs: 0,
        }),
      }),
      new AbortController().signal,
      mixed.report,
    );
    expect(mixed.progress.at(-1)?.permissionDenied).toBe(false);
    const remote = recorder();
    await runScan(
      job({ addresses: [ip('8.8.8.8')] }),
      probes({ ping: null, connect: async () => ({ outcome: 'denied', rttMs: 0 }) }),
      new AbortController().signal,
      remote.report,
    );
    expect(remote.progress.at(-1)?.permissionDenied).toBe(false);
  });

  it('looks up mDNS only for local hosts and NetBIOS only for local or private ones', async () => {
    const mdns = vi.fn<NameLookup>(async () => 'nas.local');
    const netbios = vi.fn<NameLookup>(async () => 'NAS');
    const rec = recorder();
    await runScan(
      job({ addresses: [ip('192.168.1.1'), ip('10.9.9.9'), ip('8.8.8.8')], resolveNames: true }),
      probes({
        ping: async () => ({ alive: true, rttMs: 1 }),
        reverseDns: () => async (address) => (address === ip('8.8.8.8') ? 'dns.example' : null),
        mdns,
        netbios,
      }),
      new AbortController().signal,
      rec.report,
    );
    expect(mdns.mock.calls.map(([a]) => a)).toEqual([ip('192.168.1.1')]);
    expect(netbios.mock.calls.map(([a]) => a).sort()).toEqual(
      [ip('10.9.9.9'), ip('192.168.1.1')].sort(),
    );
    expect(rec.hosts.get(ip('8.8.8.8'))?.reverseDns).toBe('dns.example');
    expect(rec.hosts.get(ip('192.168.1.1'))).toMatchObject({
      mdnsName: 'nas.local',
      netbiosName: 'NAS',
    });
  });

  it('checks ports on alive hosts and stops at the probe cap', async () => {
    const connect = vi.fn(async (_address: number, port: number) => ({
      outcome: (port === 22 ? 'open' : 'refused') as ConnectOutcome,
      rttMs: 1,
    }));
    const rec = recorder();
    await runScan(
      job({ ports: [22, 80, 443], maxPortProbes: 4, gateway: null }),
      probes({ ping: async () => ({ alive: true, rttMs: 1 }), connect }),
      new AbortController().signal,
      rec.report,
    );
    expect(connect).toHaveBeenCalledTimes(4);
    expect(rec.hosts.get(ip('192.168.1.1'))?.openPorts).toEqual([22]);
    // The cap left the second host one probe, so it gets a partial list; the third gets none.
    expect(rec.hosts.get(ip('192.168.1.2'))?.openPorts).toEqual([22]);
    expect(rec.hosts.get(ip('192.168.1.3'))?.openPorts).toBeNull();
    expect(rec.progress.at(-1)).toMatchObject({ phase: 'ports', done: 4, total: 4 });
  });

  it('stops promptly when cancelled', async () => {
    const controller = new AbortController();
    let started = 0;
    const ping = async (_address: number, signal: AbortSignal) => {
      started += 1;
      if (started === 2) controller.abort();
      return new Promise<{ alive: boolean; rttMs: number | null }>((resolve) =>
        signal.aborted
          ? resolve({ alive: false, rttMs: null })
          : signal.addEventListener('abort', () => resolve({ alive: false, rttMs: null })),
      );
    };
    const addresses = Array.from({ length: 200 }, (_, index) => ip('10.0.0.1') + index);
    const outcome = await runScan(
      job({ addresses, maxConcurrency: 2 }),
      probes({ ping }),
      controller.signal,
      recorder().report,
    );
    expect(outcome).toBe('cancelled');
    expect(started).toBeLessThanOrEqual(3);
  });
});
