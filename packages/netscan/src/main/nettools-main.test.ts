import { describe, expect, it } from 'vitest';
import {
  eventChannels,
  invokeChannels,
  NET_TOOLS_MAX_RUNS,
  type EventChannel,
  type InvokeChannel,
  type InvokeRequest,
  type InvokeResponse,
  type MainRegistry,
  type NetToolEvent,
  type NetToolJob,
} from '@boafodesk/contracts';
import type { HostToolJob } from '../host/protocol';
import {
  MAX_RUNS_PER_WINDOW,
  MAX_STARTS_PER_MINUTE,
  registerNetToolsMain,
  toHostJob,
  type NetToolsMainDeps,
} from './nettools-main';
import type { ToolEventListener, ToolHostLink } from './tool-host-client';

class FakeToolHost implements ToolHostLink {
  readonly started = new Map<string, { job: HostToolJob; listener: ToolEventListener }>();
  readonly cancelled: string[] = [];
  stopped = false;
  failNext: Error | null = null;
  start(runId: string, job: HostToolJob, listener: ToolEventListener): void {
    if (this.failNext) {
      const error = this.failNext;
      this.failNext = null;
      throw error;
    }
    this.started.set(runId, { job, listener });
  }
  cancel(runId: string): void {
    this.cancelled.push(runId);
  }
  async stop(): Promise<void> {
    this.stopped = true;
  }
  emit(runId: string, event: NetToolEvent): void {
    this.started.get(runId)?.listener(event);
  }
}

class Harness {
  readonly host = new FakeToolHost();
  readonly events: { windowId: number; channel: EventChannel; payload: unknown }[] = [];
  windows = [1, 2];
  time = 0;
  hostsCreated = 0;
  private gone: (windowId: number) => void = () => undefined;
  private readonly handlers = new Map<
    string,
    (request: unknown, sender: { windowId: number }) => unknown
  >();
  private shutdownHook: () => Promise<void> = async () => undefined;
  private ids = 0;

  constructor(deps: Partial<NetToolsMainDeps> = {}) {
    const registry = {
      handle: (channel: string, handler: never) => {
        this.handlers.set(channel, handler);
      },
      send: (windowId: number, channel: EventChannel, payload: unknown) => {
        this.events.push({ windowId, channel, payload: eventChannels[channel].parse(payload) });
      },
      onShutdown: (hook: () => Promise<void>) => {
        this.shutdownHook = hook;
      },
    } as unknown as MainRegistry;
    registerNetToolsMain(registry, {
      createToolHost: () => {
        this.hostsCreated += 1;
        return this.host;
      },
      windowIds: () => this.windows,
      onWindowGone: (listener) => {
        this.gone = listener;
      },
      platform: 'linux',
      env: {},
      find: async (paths) => paths[0] ?? null,
      isFlatpak: () => false,
      now: () => this.time,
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

  start(job: NetToolJob = ports, windowId = 1): Promise<void> {
    return this.invoke('nettools:start', { runId: this.nextId(), job }, windowId);
  }

  nextId(): string {
    this.ids += 1;
    return `run-${String(this.ids).padStart(4, '0')}`;
  }

  windowGone(windowId: number): void {
    this.gone(windowId);
  }

  shutdown(): Promise<void> {
    return this.shutdownHook();
  }
}

const ports: NetToolJob = { tool: 'ports', target: '192.0.2.7', family: 'auto', ports: '22,80-81' };
const trace: NetToolJob = { tool: 'traceroute', target: '192.0.2.7', family: 'auto' };

describe('toHostJob', () => {
  it('parses the port list and caps it at 100 ports', () => {
    expect(toHostJob(ports)).toEqual({ ...ports, ports: [22, 80, 81] });
    expect(() => toHostJob({ ...ports, ports: '1-101' })).toThrow('at most 100 ports');
    expect(() => toHostJob({ ...ports, ports: 'abc' })).toThrow();
  });
});

describe('registerNetToolsMain', () => {
  it('reports which commands exist, hiding a missing traceroute only in Flatpak', async () => {
    expect(await new Harness().invoke('nettools:capabilities', undefined)).toEqual({
      ping: true,
      traceroute: 'available',
    });
    const none = { find: async () => null };
    expect(await new Harness(none).invoke('nettools:capabilities', undefined)).toEqual({
      ping: false,
      traceroute: 'missing',
    });
    expect(
      await new Harness({ ...none, isFlatpak: () => true }).invoke(
        'nettools:capabilities',
        undefined,
      ),
    ).toEqual({
      ping: false,
      traceroute: 'hidden',
    });
  });

  it('starts the host once and sends events only to the window that started the run', async () => {
    const harness = new Harness();
    await harness.invoke('nettools:start', { runId: 'run-aaaa', job: ports }, 2);
    await harness.invoke('nettools:start', { runId: 'run-bbbb', job: ports }, 2);
    expect(harness.hostsCreated).toBe(1);
    harness.host.emit('run-aaaa', { type: 'resolved', address: '192.0.2.7' });
    expect(harness.events).toEqual([
      {
        windowId: 2,
        channel: 'nettools:event',
        payload: { runId: 'run-aaaa', event: { type: 'resolved', address: '192.0.2.7' } },
      },
    ]);
  });

  it('refuses a run id that is in use', async () => {
    const harness = new Harness();
    await harness.invoke('nettools:start', { runId: 'run-aaaa', job: ports });
    await expect(
      harness.invoke('nettools:start', { runId: 'run-aaaa', job: ports }),
    ).rejects.toThrow();
  });

  it('limits runs per window and across the app', async () => {
    const harness = new Harness();
    harness.windows = [1, 2, 3];
    for (let run = 0; run < MAX_RUNS_PER_WINDOW; run += 1) await harness.start(ports, 1);
    await expect(harness.start(ports, 1)).rejects.toThrow('in this window');
    for (let run = 0; run < NET_TOOLS_MAX_RUNS - MAX_RUNS_PER_WINDOW; run += 1)
      await harness.start(ports, 2);
    await expect(harness.start(ports, 3)).rejects.toThrow('Too many network tools are running.');
  });

  it('frees a slot when a run finishes', async () => {
    const harness = new Harness();
    for (let run = 0; run < MAX_RUNS_PER_WINDOW; run += 1) await harness.start();
    const [first] = harness.host.started.keys();
    harness.host.emit(first as string, { type: 'finished', outcome: 'done' });
    await expect(harness.start()).resolves.toBeUndefined();
  });

  it('runs one trace at a time', async () => {
    const harness = new Harness();
    await harness.start(trace, 1);
    await expect(harness.start(trace, 2)).rejects.toThrow('A trace is already running');
  });

  it('limits starts per window per minute, also across a reload', async () => {
    const harness = new Harness();
    for (let run = 0; run < MAX_STARTS_PER_MINUTE; run += 1) {
      await harness.start();
      const [runId] = [...harness.host.started.keys()].slice(-1);
      harness.host.emit(runId as string, { type: 'finished', outcome: 'done' });
    }
    harness.windowGone(1);
    await expect(harness.start()).rejects.toThrow('in the last minute');
    await expect(harness.start(ports, 2)).resolves.toBeUndefined();
    harness.time = 60_000;
    await expect(harness.start()).resolves.toBeUndefined();
  });

  it('cancels only for the window that owns the run', async () => {
    const harness = new Harness();
    await harness.invoke('nettools:start', { runId: 'run-aaaa', job: ports }, 1);
    await harness.invoke('nettools:cancel', { runId: 'run-aaaa' }, 2);
    expect(harness.host.cancelled).toEqual([]);
    await harness.invoke('nettools:cancel', { runId: 'run-aaaa' }, 1);
    expect(harness.host.cancelled).toEqual(['run-aaaa']);
  });

  it('cancels a window’s runs when its page is gone', async () => {
    const harness = new Harness();
    await harness.invoke('nettools:start', { runId: 'run-aaaa', job: ports }, 1);
    await harness.invoke('nettools:start', { runId: 'run-bbbb', job: ports }, 2);
    harness.windowGone(1);
    expect(harness.host.cancelled).toEqual(['run-aaaa']);
  });

  it('stops sending to a window that closed, and cancels its run', async () => {
    const harness = new Harness();
    await harness.invoke('nettools:start', { runId: 'run-aaaa', job: ports }, 2);
    harness.windows = [1];
    harness.host.emit('run-aaaa', { type: 'resolved', address: '192.0.2.7' });
    expect(harness.events).toEqual([]);
    expect(harness.host.cancelled).toEqual(['run-aaaa']);
  });

  it('turns a host failure into a message and frees the slot', async () => {
    const harness = new Harness();
    harness.host.failNext = new Error(
      'The network tools process keeps stopping. Try again in a minute.',
    );
    await expect(harness.start()).rejects.toThrow('keeps stopping');
    for (let run = 0; run < MAX_RUNS_PER_WINDOW; run += 1) await harness.start();
  });

  it('stops the host and refuses new runs on shutdown', async () => {
    const harness = new Harness();
    await harness.start();
    await harness.shutdown();
    expect(harness.host.stopped).toBe(true);
    await expect(harness.start()).rejects.toThrow('closing');
  });
});
