import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InterfaceCounters } from './counters';
import type { NetHostPlatform } from './platform';
import { hostEventSchema, type HostEvent, type NetworkProbe } from './protocol';
import { NetHostService } from './service';

const probe: NetworkProbe = {
  kind: 'wifi',
  interfaceName: 'en0',
  gatewayMac: '2a:10:4f:0a:0b:01',
  gatewayIp: '192.168.1.1',
  ssid: null,
  metered: null,
  vpn: false,
};

function setup() {
  let bytes = 0;
  let clock = 0;
  const reads: number[] = [];
  const platform: NetHostPlatform & { fail: boolean } = {
    fail: false,
    counters: {
      read: async (): Promise<InterfaceCounters[]> => {
        reads.push(clock);
        if (platform.fail) throw new Error('boom');
        return [{ name: 'en0', rxBytes: bytes, txBytes: bytes / 2 }];
      },
    },
    prober: { probe: async () => probe },
    dispose: vi.fn(),
  };
  const events: HostEvent[] = [];
  const service = new NetHostService((event) => events.push(hostEventSchema.parse(event)), {
    platform,
    now: () => clock,
  });
  return {
    service,
    events,
    platform,
    reads,
    advance: async (ms: number, addBytes: number) => {
      bytes += addBytes;
      clock += ms;
      await vi.advanceTimersByTimeAsync(ms);
    },
  };
}

describe('NetHostService', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('samples once a second only between start and stop', async () => {
    const host = setup();
    host.service.handle({ type: 'sample:start' });
    host.service.handle({ type: 'sample:start' });
    await vi.advanceTimersByTimeAsync(0);
    await host.advance(1000, 125_000);
    expect(host.events).toEqual([
      { type: 'samples', samples: [{ t: 1000, rxBps: 1_000_000, txBps: 500_000 }] },
    ]);
    host.service.handle({ type: 'sample:stop' });
    const reads = host.reads.length;
    await host.advance(5000, 0);
    expect(host.reads.length).toBe(reads);
  });

  it('reports a failing source once per failure streak', async () => {
    const host = setup();
    host.platform.fail = true;
    host.service.handle({ type: 'sample:start' });
    await host.advance(3000, 0);
    expect(host.events.filter((event) => event.type === 'error')).toHaveLength(1);
    await host.service.shutdown();
    expect(host.platform.dispose).toHaveBeenCalled();
  });

  it('answers a probe with the request id', async () => {
    const host = setup();
    host.service.handle({ type: 'network:probe', id: 'p1' });
    await vi.advanceTimersByTimeAsync(0);
    expect(host.events).toEqual([{ type: 'network', id: 'p1', probe }]);
  });

  it('turns a probe failure into an error without details', async () => {
    const host = setup();
    host.platform.prober.probe = async () => {
      throw new Error('arp: secret output');
    };
    host.service.handle({ type: 'network:probe', id: 'p2' });
    await vi.advanceTimersByTimeAsync(0);
    expect(host.events).toEqual([
      { type: 'error', id: 'p2', message: 'Network probe failed: Error' },
    ]);
  });
});
