import type { NetworkInterfaceInfo } from 'node:os';
import {
  eventChannels,
  invokeChannels,
  isUserFacingError,
  type EventChannel,
  type EventPayload,
  type InvokeChannel,
  type InvokeRequest,
  type InvokeResponse,
  type MainRegistry,
  type ScanRequest,
  type SettingsStore,
} from '@boafodesk/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FoundHost, ScanJob } from '../host/protocol';
import { parseIpv4 } from '../shared/ipv4';
import {
  registerNetscanMain,
  SEND_INTERVAL_MS,
  type ConfirmPrompt,
  type NetscanMainDeps,
} from './netscan-main';
import type { ScanEventListener, ScanHostLink } from './scan-host-client';
import { memoryDatabase } from './test-support';

const ip = (text: string): number => parseIpv4(text) as number;

class MemorySettings implements SettingsStore {
  readonly values = new Map<string, unknown>();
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

class FakeTimers {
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
  get size(): number {
    return this.pending.size;
  }
  fire(): void {
    const callbacks = [...this.pending.values()];
    this.pending.clear();
    for (const callback of callbacks) callback();
  }
}

class FakeScanHost implements ScanHostLink {
  readonly started: { scanId: string; job: ScanJob; listener: ScanEventListener }[] = [];
  readonly cancelled: string[] = [];
  stopped = false;
  failStart: Error | null = null;
  start(scanId: string, job: ScanJob, listener: ScanEventListener): void {
    if (this.failStart) throw this.failStart;
    this.started.push({ scanId, job, listener });
  }
  cancel(scanId: string): void {
    this.cancelled.push(scanId);
  }
  async stop(): Promise<void> {
    this.stopped = true;
  }
  get last(): { scanId: string; job: ScanJob; listener: ScanEventListener } {
    const last = this.started.at(-1);
    if (!last) throw new Error('No scan started');
    return last;
  }
}

const iface = (address: string, netmask: string): NetworkInterfaceInfo => ({
  address,
  netmask,
  family: 'IPv4',
  mac: '00:00:00:00:00:00',
  internal: false,
  cidr: null,
});

const found = (address: string, change: Partial<FoundHost> = {}): FoundHost => ({
  ip: ip(address),
  rttMs: 1,
  mac: null,
  reverseDns: null,
  mdnsName: null,
  netbiosName: null,
  openPorts: null,
  ...change,
});

class Harness {
  readonly database = memoryDatabase();
  readonly settings = new MemorySettings();
  readonly timers = new FakeTimers();
  readonly scanHost = new FakeScanHost();
  readonly events: { windowId: number; channel: EventChannel; payload: unknown }[] = [];
  readonly prompts: ConfirmPrompt[] = [];
  readonly written = new Map<string, string>();
  readonly sent: { address: number; port: number }[] = [];
  confirmAnswer = true;
  savePath: string | null = '/tmp/scan.csv';
  readonly main: ReturnType<typeof registerNetscanMain>;
  private readonly handlers = new Map<
    string,
    (request: unknown, sender: { windowId: number }) => unknown
  >();
  private ids = 0;

  constructor(deps: Partial<NetscanMainDeps> = {}) {
    const registry: MainRegistry = {
      handle: (channel, handler) => {
        this.handlers.set(channel, handler as never);
      },
      send: (windowId, channel, payload) => {
        this.events.push({ windowId, channel, payload: eventChannels[channel].parse(payload) });
      },
      registerSetting: () => undefined,
      sendPort: () => false,
      registerMigrations: () => undefined,
      onReady: () => undefined,
      onShutdown: () => undefined,
      provide: () => undefined,
      service: ((name: string) => {
        if (name === 'database') return this.database.db;
        if (name === 'settings') return this.settings;
        throw new Error(`No service ${name}`);
      }) as MainRegistry['service'],
    };
    this.main = registerNetscanMain(registry, {
      createScanHost: () => this.scanHost,
      windowIds: () => [1, 2],
      interfaces: () => ({
        en0: [iface('192.168.1.50', '255.255.255.0')],
        lo0: [{ ...iface('127.0.0.1', '255.0.0.0'), internal: true }],
      }),
      defaultRoute: async () => ({ interfaceName: 'en0', gateway: ip('192.168.1.1') }),
      confirm: async (_windowId, prompt) => {
        this.prompts.push(prompt);
        return this.confirmAnswer;
      },
      saveCsvPath: async () => this.savePath,
      ouiDir: () => '/nonexistent/netscan-test',
      fetch: async () => {
        throw new Error('no network in tests');
      },
      now: () => 1_700_000_000_000,
      timers: this.timers,
      newId: () => `scan-${(this.ids += 1)}`,
      writeFile: async (path, data) => {
        this.written.set(path, data);
      },
      sendBroadcast: async (_packet, address, port) => {
        this.sent.push({ address, port });
      },
      ...deps,
    });
  }

  async invoke<C extends InvokeChannel>(
    channel: C,
    request: InvokeRequest<C>,
    windowId = 1,
  ): Promise<InvokeResponse<C>> {
    const handler = this.handlers.get(channel);
    if (!handler) throw new Error(`No handler for ${channel}`);
    const result = await handler(invokeChannels[channel].request.parse(request), { windowId });
    return invokeChannels[channel].response.parse(result) as InvokeResponse<C>;
  }

  eventsOn<C extends EventChannel>(channel: C, windowId = 1): EventPayload<C>[] {
    return this.events
      .filter((event) => event.channel === channel && event.windowId === windowId)
      .map((event) => event.payload as EventPayload<C>);
  }

  async dispose(): Promise<void> {
    await this.main.shutdown();
    this.database.close();
  }
}

const request = (target: string, ports: ScanRequest['ports'] = { kind: 'none' }): ScanRequest => ({
  target,
  ports,
  resolveNames: true,
});

let harness: Harness | null = null;
const setup = (deps: Partial<NetscanMainDeps> = {}): Harness => {
  harness = new Harness(deps);
  return harness;
};

afterEach(async () => {
  await harness?.dispose();
  harness = null;
});

/** Runs a scan of 192.168.1.0/30 to the end with two hosts found. */
async function finishedScan(h: Harness): Promise<string> {
  const started = await h.invoke('scanner:start', request('192.168.1.1-2', { kind: 'common' }));
  const scanId = started?.scanId as string;
  h.scanHost.last.listener({
    type: 'hosts',
    scanId,
    hosts: [
      found('192.168.1.2', { openPorts: [22, 80] }),
      found('192.168.1.1', { mac: 'aa:bb:cc:dd:ee:01' }),
    ],
  });
  h.scanHost.last.listener({ type: 'finished', scanId, outcome: 'done' });
  return scanId;
}

describe('netscan main', () => {
  it('lists local subnets and checks targets', async () => {
    const h = setup();
    expect(await h.invoke('scanner:subnets', undefined)).toEqual([
      { interface: 'en0', address: '192.168.1.50', cidr: '192.168.1.0/24', primary: true },
    ]);
    expect(await h.invoke('scanner:targets:check', { target: '192.168.1.0/24' })).toEqual({
      error: null,
      addressCount: 254,
      scope: 'local',
    });
    expect((await h.invoke('scanner:targets:check', { target: '8.8.8.8' })).scope).toBe('public');
    expect((await h.invoke('scanner:targets:check', { target: '224.0.0.1' })).error).not.toBeNull();
  });

  it('starts a local scan without asking and builds the job from settings', async () => {
    const h = setup();
    h.settings.values.set('scanner.maxConcurrency', 32);
    h.settings.values.set('scanner.maxRatePerSecond', 'bad');
    const started = await h.invoke(
      'scanner:start',
      request('192.168.1.10-12', { kind: 'custom', ports: '22,80' }),
    );
    expect(started).toEqual({ scanId: 'scan-1' });
    expect(h.prompts).toEqual([]);
    expect(h.scanHost.last.job).toMatchObject({
      addresses: [ip('192.168.1.10'), ip('192.168.1.11'), ip('192.168.1.12')],
      ports: [22, 80],
      resolveNames: true,
      maxConcurrency: 32,
      maxRatePerSecond: 200,
      maxPortProbes: 1_048_576,
      linkSubnets: [{ network: ip('192.168.1.0'), prefix: 24 }],
      gateway: ip('192.168.1.1'),
    });
    expect(h.eventsOn('scanner:progress', 2)[0]).toMatchObject({
      scanId: 'scan-1',
      phase: 'discovery',
      total: 3,
    });
  });

  it('asks before a public target and resolves null when declined', async () => {
    const h = setup();
    h.confirmAnswer = false;
    expect(await h.invoke('scanner:start', request('8.8.8.8'))).toBeNull();
    expect(h.prompts[0]?.message).toContain('public');
    expect(h.scanHost.started).toHaveLength(0);
    h.confirmAnswer = true;
    expect(await h.invoke('scanner:start', request('8.8.8.8'))).toEqual({ scanId: 'scan-1' });
  });

  it('asks before a full port scan and refuses large ones', async () => {
    const h = setup();
    await expect(
      h.invoke('scanner:start', request('192.168.1.1-17', { kind: 'full' })),
    ).rejects.toThrow('at most 16');
    expect(h.prompts).toHaveLength(0);
    h.confirmAnswer = false;
    expect(await h.invoke('scanner:start', request('192.168.1.1-16', { kind: 'full' }))).toBeNull();
    expect(h.prompts[0]?.message).toContain('65,535');
  });

  it('refuses bad targets and a second scan', async () => {
    const h = setup();
    await expect(h.invoke('scanner:start', request('10.0.0.0/8'))).rejects.toThrow();
    await expect(
      h.invoke('scanner:start', request('192.168.1.1', { kind: 'custom', ports: '99999' })),
    ).rejects.toThrow();
    await h.invoke('scanner:start', request('192.168.1.1'));
    await expect(h.invoke('scanner:start', request('192.168.1.2'))).rejects.toThrow(
      'already running',
    );
  });

  it('batches hosts every 250 ms to every window, drops addresses outside the target and adds services', async () => {
    const h = setup();
    expect(SEND_INTERVAL_MS).toBe(250);
    const { scanId } = (await h.invoke(
      'scanner:start',
      request('192.168.1.1-2', { kind: 'common' }),
    )) as { scanId: string };
    const listener = h.scanHost.last.listener;
    listener({ type: 'hosts', scanId, hosts: [found('192.168.1.2', { openPorts: [22, 8081] })] });
    listener({ type: 'hosts', scanId, hosts: [found('192.168.1.1'), found('10.9.9.9')] });
    expect(h.eventsOn('scanner:hosts')).toHaveLength(0);
    expect(h.timers.size).toBe(1);
    h.timers.fire();
    for (const windowId of [1, 2]) {
      const batches = h.eventsOn('scanner:hosts', windowId);
      expect(batches).toHaveLength(1);
      expect(batches[0]?.hosts.map((host) => host.ip)).toEqual(['192.168.1.1', '192.168.1.2']);
      expect(batches[0]?.hosts[1]?.openPorts).toEqual([
        { port: 22, service: 'ssh' },
        { port: 8081, service: null },
      ]);
    }
    expect(h.eventsOn('scanner:progress').at(-1)?.hostsAlive).toBe(2);
  });

  it('sends a phase change at once and keeps the finished scan', async () => {
    const h = setup();
    const scanId = await finishedScan(h);
    expect(h.eventsOn('scanner:progress').at(-1)).toMatchObject({ phase: 'done', hostsAlive: 2 });
    const current = await h.invoke('scanner:current', undefined);
    expect(current?.status.scanId).toBe(scanId);
    expect(current?.hosts.map((host) => host.ip)).toEqual(['192.168.1.1', '192.168.1.2']);
  });

  it('reports a crash or a failed start as an error phase', async () => {
    const h = setup();
    const { scanId } = (await h.invoke('scanner:start', request('192.168.1.1'))) as {
      scanId: string;
    };
    h.scanHost.last.listener({
      type: 'finished',
      scanId,
      outcome: 'error',
      message: 'The scan process stopped unexpectedly.',
    });
    expect(h.eventsOn('scanner:progress').at(-1)).toMatchObject({
      phase: 'error',
      message: 'The scan process stopped unexpectedly.',
    });
    h.scanHost.failStart = new Error('The scan process keeps stopping. Try again in a minute.');
    await expect(h.invoke('scanner:start', request('192.168.1.1'))).rejects.toThrow(
      'keeps stopping',
    );
    expect(h.eventsOn('scanner:progress').at(-1)).toMatchObject({ phase: 'error' });
  });

  it('cancels only the running scan', async () => {
    const h = setup();
    const { scanId } = (await h.invoke('scanner:start', request('192.168.1.1'))) as {
      scanId: string;
    };
    await h.invoke('scanner:cancel', { scanId: 'other' });
    await h.invoke('scanner:cancel', { scanId });
    expect(h.scanHost.cancelled).toEqual([scanId]);
  });

  it('saves, lists, gets, renames, deletes and announces changes', async () => {
    const h = setup();
    const { scanId } = (await h.invoke('scanner:start', request('192.168.1.1'))) as {
      scanId: string;
    };
    await expect(h.invoke('scanner:saved:save', { scanId, name: 'x' })).rejects.toThrow(
      'still running',
    );
    h.scanHost.last.listener({ type: 'finished', scanId, outcome: 'cancelled' });
    const done = await finishedScan(h);
    await expect(h.invoke('scanner:saved:save', { scanId: done, name: '   ' })).rejects.toThrow(
      'name',
    );
    const saved = await h.invoke('scanner:saved:save', { scanId: done, name: ' Office ' });
    expect(saved).toMatchObject({ name: 'Office', target: '192.168.1.1-2', hostCount: 2 });
    expect(await h.invoke('scanner:saved:list', undefined)).toEqual([saved]);
    expect((await h.invoke('scanner:saved:get', { id: saved.id })).hosts).toHaveLength(2);
    expect((await h.invoke('scanner:saved:rename', { id: saved.id, name: 'Lab' })).name).toBe(
      'Lab',
    );
    await h.invoke('scanner:saved:delete', { id: saved.id });
    await expect(h.invoke('scanner:saved:get', { id: saved.id })).rejects.toThrow('Unknown');
    await expect(h.invoke('scanner:saved:delete', { id: saved.id })).rejects.toThrow('Unknown');
    expect(h.eventsOn('scanner:savedChanged', 2)).toHaveLength(3);
  });

  it('diffs a saved scan against the current one and exports CSV', async () => {
    const h = setup();
    const first = await finishedScan(h);
    const saved = await h.invoke('scanner:saved:save', { scanId: first, name: 'Before' });
    const { scanId } = (await h.invoke('scanner:start', request('192.168.1.1-2'))) as {
      scanId: string;
    };
    h.scanHost.last.listener({
      type: 'hosts',
      scanId,
      hosts: [found('192.168.1.1', { mac: 'aa:bb:cc:dd:ee:02' })],
    });
    h.scanHost.last.listener({ type: 'finished', scanId, outcome: 'done' });
    const diff = await h.invoke('scanner:diff', {
      before: { savedId: saved.id },
      after: { scanId },
    });
    expect(diff.removed.map((host) => host.ip)).toEqual(['192.168.1.2']);
    expect(diff.changed[0]?.fields).toEqual(['mac']);
    await expect(
      h.invoke('scanner:diff', { before: { scanId: 'old' }, after: { scanId } }),
    ).rejects.toThrow('Unknown scan');

    expect(await h.invoke('scanner:export', { savedId: saved.id })).toEqual({
      path: '/tmp/scan.csv',
    });
    expect(h.written.get('/tmp/scan.csv')).toContain('192.168.1.2,1,,,,,,22/ssh 80/http');
    h.savePath = null;
    expect(await h.invoke('scanner:export', { scanId })).toEqual({ path: null });
  });

  it('tells the user why an export could not be written', async () => {
    const h = setup({
      writeFile: async () => {
        throw new Error("EACCES: permission denied, open '/tmp/scan.csv'");
      },
    });
    const failure: unknown = await h
      .invoke('scanner:export', { scanId: await finishedScan(h) })
      .catch((error: unknown) => error);
    expect(isUserFacingError(failure) && failure.message).toContain('permission denied');
  });

  it('wakes only through local broadcast addresses', async () => {
    const h = setup();
    await h.invoke('scanner:wake', { mac: 'aa:bb:cc:dd:ee:ff' });
    await h.invoke('scanner:wake', { mac: 'aa:bb:cc:dd:ee:ff', broadcast: '192.168.1.255' });
    expect(h.sent).toEqual([
      { address: ip('192.168.1.255'), port: 9 },
      { address: ip('192.168.1.255'), port: 9 },
    ]);
    await expect(
      h.invoke('scanner:wake', { mac: 'aa:bb:cc:dd:ee:ff', broadcast: '10.0.0.255' }),
    ).rejects.toSatisfy(
      (error) => isUserFacingError(error) && /not the broadcast address/.test(error.message),
    );
  });

  it('reports the vendor list status without downloading it', async () => {
    const fetch = vi.fn<NetscanMainDeps['fetch']>();
    const h = setup({ fetch });
    expect(await h.invoke('scanner:oui:status', undefined)).toEqual({
      consented: false,
      downloadedAt: null,
      entries: 0,
      downloading: false,
      lastError: null,
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('stops scan-host on shutdown and refuses new scans', async () => {
    const h = setup();
    await h.invoke('scanner:start', request('192.168.1.1'));
    await h.main.shutdown();
    expect(h.scanHost.stopped).toBe(true);
    await expect(h.invoke('scanner:start', request('192.168.1.2'))).rejects.toThrow('closing');
  });
});
