import { networkInterfaces } from 'node:os';
import {
  invokeChannels,
  type InvokeChannel,
  type InvokeRequest,
  type InvokeResponse,
  type MainRegistry,
  type ScanHost,
  type SettingsStore,
} from '@boafodesk/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { realProbes, ScanHostService } from '../host';
import { tcpConnect } from '../host/tcp';
import { registerNetscanMain, type NetscanMain } from '../main/netscan-main';
import { readDefaultRoute } from '../main/route';
import type { ScanEventListener, ScanHostLink } from '../main/scan-host-client';
import { memoryDatabase } from '../main/test-support';
import { parseIpv4 } from '../shared/ipv4';

/*
 * Scans the Docker network in ../../acceptance/compose.yml with the real
 * probes. Runs only inside that network: `packages/netscan/acceptance/run.sh`
 * starts it and sets BOAFODESK_SCAN_ACCEPTANCE=1.
 */

const ENABLED = process.env['BOAFODESK_SCAN_ACCEPTANCE'] === '1';
const ip = (text: string): number => parseIpv4(text) as number;

class MemorySettings implements SettingsStore {
  readonly values = new Map<string, unknown>([
    ['scanner.maxConcurrency', 64],
    ['scanner.maxRatePerSecond', 200],
  ]);
  get<T>(key: string): T {
    return this.values.get(key) as T;
  }
  set(key: string, value: unknown): void {
    this.values.set(key, value);
  }
  onChange(): () => void {
    return () => undefined;
  }
}

/** Runs ScanHostService in this process instead of a utility process. */
class InProcessScanHost implements ScanHostLink {
  private listener: ScanEventListener | null = null;
  private readonly service = new ScanHostService((event) => {
    if (event.type === 'error') {
      this.listener?.({ type: 'finished', outcome: 'error', message: event.message });
      return;
    }
    this.listener?.(event);
  }, realProbes);

  start(scanId: string, job: Parameters<ScanHostLink['start']>[1], listener: ScanEventListener) {
    this.listener = listener;
    this.service.handle({ type: 'scan:start', scanId, job });
  }
  cancel(scanId: string): void {
    this.service.handle({ type: 'scan:cancel', scanId });
  }
  async stop(): Promise<void> {
    await this.service.shutdown();
  }
}

/** Waits until a TCP port accepts connections; sshd and nc start a little late. */
async function waitForPort(address: string, port: number, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await tcpConnect(ip(address), port, new AbortController().signal);
    if (result.outcome === 'open') return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`${address}:${port} did not open within ${timeoutMs} ms`);
}

describe.runIf(ENABLED)('scanner on the Docker test network', () => {
  const database = memoryDatabase();
  const handlers = new Map<string, (request: unknown, sender: { windowId: number }) => unknown>();
  let main: NetscanMain;

  async function invoke<C extends InvokeChannel>(
    channel: C,
    request: InvokeRequest<C>,
  ): Promise<InvokeResponse<C>> {
    const handler = handlers.get(channel);
    if (!handler) throw new Error(`No handler for ${channel}`);
    const result = await handler(invokeChannels[channel].request.parse(request), { windowId: 1 });
    return invokeChannels[channel].response.parse(result) as InvokeResponse<C>;
  }

  beforeAll(async () => {
    const settings = new MemorySettings();
    const registry: MainRegistry = {
      handle: (channel, handler) => {
        handlers.set(channel, handler as never);
      },
      send: () => undefined,
      registerSetting: () => undefined,
      sendPort: () => false,
      registerMigrations: () => undefined,
      onReady: () => undefined,
      onShutdown: () => undefined,
      provide: () => undefined,
      service: ((name: string) => {
        if (name === 'database') return database.db;
        if (name === 'settings') return settings;
        throw new Error(`No service ${name}`);
      }) as MainRegistry['service'],
    };
    main = registerNetscanMain(registry, {
      createScanHost: () => new InProcessScanHost(),
      windowIds: () => [1],
      interfaces: () => networkInterfaces(),
      defaultRoute: (table) => readDefaultRoute(table, { platform: process.platform }),
      confirm: async () => true,
      saveCsvPath: async () => null,
      ouiDir: () => '/nonexistent/netscan-acceptance',
      fetch: async () => {
        throw new Error('The acceptance test does not download the vendor list');
      },
    });
    await waitForPort('172.30.99.10', 22);
    await waitForPort('172.30.99.11', 80);
    await waitForPort('172.30.99.13', 445);
  }, 90_000);

  afterAll(async () => {
    await main.shutdown();
    database.close();
  });

  it('finds every container with its open ports and names', async () => {
    const started = await invoke('scanner:start', {
      target: '172.30.99.8-172.30.99.14',
      ports: { kind: 'custom', ports: '22,80,445' },
      resolveNames: true,
    });
    expect(started).not.toBeNull();

    let current = await invoke('scanner:current', undefined);
    const deadline = Date.now() + 60_000;
    while (current && !['done', 'cancelled', 'error'].includes(current.status.phase)) {
      if (Date.now() > deadline) throw new Error('The scan did not finish within 60 s');
      await new Promise((resolve) => setTimeout(resolve, 250));
      current = await invoke('scanner:current', undefined);
    }
    expect(current?.status.phase).toBe('done');
    expect(current?.status.permissionDenied).toBe(false);

    const hosts = new Map<string, ScanHost>(
      (current?.hosts ?? []).filter((h) => h.alive).map((h) => [h.ip, h]),
    );
    const ports = (address: string): number[] =>
      (hosts.get(address)?.openPorts ?? []).map((open) => open.port).sort((a, b) => a - b);

    expect([...hosts.keys()].sort()).toEqual([
      '172.30.99.10',
      '172.30.99.11',
      '172.30.99.12',
      '172.30.99.13',
    ]);
    expect(ports('172.30.99.10')).toEqual([22]);
    expect(ports('172.30.99.11')).toEqual([80]);
    expect(ports('172.30.99.12')).toEqual([]);
    expect(ports('172.30.99.13')).toEqual([445]);

    for (const [address, host] of hosts) {
      // Docker's DNS answers reverse lookups with the container name.
      expect(host.reverseDns, address).toMatch(/boafodesk-scan/);
      // Docker MACs are locally administered, so the vendor list has no entry.
      expect(host.vendor, address).toBeNull();
      expect(host.mac, address).toMatch(/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i);
    }
  }, 90_000);
});
