import { describe, expect, it, vi } from 'vitest';
import { parseIpv4 } from '../shared/ipv4';
import type { HostEvent, ScanJob } from './protocol';
import type { ScanProbes } from './scan-job';
import { ScanHostService } from './service';

const ip = (text: string): number => parseIpv4(text) as number;

const job: ScanJob = {
  addresses: [ip('10.0.0.1'), ip('10.0.0.2')],
  ports: [],
  resolveNames: false,
  maxConcurrency: 4,
  maxRatePerSecond: 1000,
  maxPortProbes: 100,
  linkSubnets: [],
  gateway: null,
};

const probes: ScanProbes = {
  ping: async () => ({ alive: true, rttMs: 1 }),
  connect: async () => ({ outcome: 'silent', rttMs: 1 }),
  reverseDns: () => async () => null,
  mdns: async () => null,
  netbios: async () => null,
  neighbors: async () => new Map(),
};

/** Timers that only fire when the test says so. */
class ManualTimers {
  private readonly pending = new Map<number, () => void>();
  private next = 1;
  set(callback: () => void): unknown {
    const id = this.next++;
    this.pending.set(id, callback);
    return id;
  }
  clear(handle: unknown): void {
    this.pending.delete(handle as number);
  }
  fire(): void {
    const callbacks = [...this.pending.values()];
    this.pending.clear();
    for (const callback of callbacks) callback();
  }
}

const finished = async (events: HostEvent[]): Promise<void> => {
  for (let i = 0; i < 100 && !events.some((event) => event.type === 'finished'); i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
};

describe('ScanHostService', () => {
  it('batches hosts and finishes with done', async () => {
    const events: HostEvent[] = [];
    const service = new ScanHostService(
      (event) => events.push(event),
      async () => probes,
      new ManualTimers(),
    );
    service.handle({ type: 'scan:start', scanId: 'scan-1', job });
    await finished(events);
    const hostEvents = events.filter((event) => event.type === 'hosts');
    expect(hostEvents.length).toBe(1);
    expect(hostEvents[0]?.type === 'hosts' && hostEvents[0].hosts.map((host) => host.ip)).toEqual([
      ip('10.0.0.1'),
      ip('10.0.0.2'),
    ]);
    expect(events.at(-1)).toEqual({ type: 'finished', scanId: 'scan-1', outcome: 'done' });
    expect(events.find((event) => event.type === 'progress')).toMatchObject({
      phase: 'discovery',
      done: 0,
    });
  });

  it('refuses a second scan while one runs, and cancels on request', async () => {
    const events: HostEvent[] = [];
    const slow: ScanProbes = {
      ...probes,
      ping: (_address, signal) =>
        new Promise((resolve) =>
          signal.addEventListener('abort', () => resolve({ alive: false, rttMs: null })),
        ),
    };
    const service = new ScanHostService(
      (event) => events.push(event),
      async () => slow,
      new ManualTimers(),
    );
    service.handle({ type: 'scan:start', scanId: 'scan-1', job });
    service.handle({ type: 'scan:start', scanId: 'scan-2', job });
    expect(events).toContainEqual({ type: 'error', message: 'A scan is already running' });
    service.handle({ type: 'scan:cancel', scanId: 'other' });
    service.handle({ type: 'scan:cancel', scanId: 'scan-1' });
    await finished(events);
    expect(events.at(-1)).toEqual({ type: 'finished', scanId: 'scan-1', outcome: 'cancelled' });
  });

  it('ends with a generic error when the scan throws', async () => {
    const events: HostEvent[] = [];
    const service = new ScanHostService(
      (event) => events.push(event),
      async () => {
        throw new TypeError('bug');
      },
      new ManualTimers(),
    );
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    service.handle({ type: 'scan:start', scanId: 'scan-1', job });
    await finished(events);
    spy.mockRestore();
    expect(events.at(-1)).toMatchObject({ type: 'finished', outcome: 'error' });
    await service.shutdown();
  });
});
