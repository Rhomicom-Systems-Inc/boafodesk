import {
  eventChannels,
  invokeChannels,
  type EventChannel,
  type EventPayload,
  type InvokeChannel,
  type InvokeRequest,
  type InvokeResponse,
  type MainRegistry,
  type Migration,
  type SettingsStore,
  type SqlDatabase,
} from '@boafodesk/contracts';
// @boafodesk/storage is not a dependency of this package, so tests reach its
// source directly. Adding it as a devDependency would let them import it by name.
import { applyMigrations, createSqlDatabase, openDatabase } from '@boafodesk/storage';
import type { LiveSample } from '@boafodesk/contracts';
import type { NetworkProbe } from '../host/protocol';
import type { NetHostLink } from './net-host-client';
import type { RunnerProgress, RunnerResult, RunnerTestSpec, SpeedTestRunner } from './runner-api';
import type { Timers } from './scheduler';
import { registerSpeedMain, type SpeedMain, type SpeedMainDeps } from './speed-main';
import { speedMigrations } from './store';

/** An in-memory SQLite database with the speed tables. */
export function memoryDatabase(): { db: SqlDatabase; close(): void } {
  const storage = openDatabase(':memory:');
  applyMigrations(storage.db, new Map<string, readonly Migration[]>([['speed', speedMigrations]]));
  return { db: createSqlDatabase(storage.db), close: () => storage.close() };
}

export class MemorySettings implements SettingsStore {
  readonly values = new Map<string, unknown>();
  private readonly listeners = new Map<string, Set<(value: unknown) => void>>();
  get<T>(key: string): T {
    return this.values.get(key) as T;
  }
  set(key: string, value: unknown): void {
    this.values.set(key, value);
    for (const listener of this.listeners.get(key) ?? []) listener(value);
  }
  onChange(key: string, listener: (value: unknown) => void): () => void {
    const set = this.listeners.get(key) ?? new Set();
    set.add(listener);
    this.listeners.set(key, set);
    return () => set.delete(listener);
  }
}

/** Timers driven by the test: advance() fires every timer that is due. */
export class FakeClock implements Timers {
  time = 1_000_000_000_000;
  private timers = new Map<number, { at: number; callback: () => void }>();
  private next = 1;

  now = (): number => this.time;

  set(callback: () => void, ms: number): unknown {
    const id = this.next++;
    this.timers.set(id, { at: this.time + ms, callback });
    return id;
  }

  clear(handle: unknown): void {
    this.timers.delete(handle as number);
  }

  get pending(): number {
    return this.timers.size;
  }

  async advance(ms: number): Promise<void> {
    const end = this.time + ms;
    for (;;) {
      const due = [...this.timers.entries()]
        .filter(([, timer]) => timer.at <= end)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.timers.delete(due[0]);
      this.time = due[1].at;
      due[1].callback();
      await flush();
    }
    this.time = end;
    await flush();
  }
}

/** Lets promise callbacks queued so far run. */
export const flush = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

export class FakeNetHost implements NetHostLink {
  sampling = false;
  stopped = false;
  probes = 0;
  answer: NetworkProbe | null | Error = {
    kind: 'wifi',
    interfaceName: 'en0',
    gatewayMac: '2a:10:4f:0a:0b:01',
    gatewayIp: '192.168.1.1',
    ssid: 'Home',
    metered: null,
    vpn: false,
  };
  constructor(readonly onSamples: (samples: LiveSample[]) => void) {}
  setSampling(on: boolean): void {
    this.sampling = on;
  }
  async probe(): Promise<NetworkProbe | null> {
    this.probes += 1;
    if (this.answer instanceof Error) throw this.answer;
    return this.answer;
  }
  async stop(): Promise<void> {
    this.stopped = true;
  }
}

/** A runner the test finishes by hand. */
export class FakeRunner implements SpeedTestRunner {
  specs: RunnerTestSpec[] = [];
  disposed = false;
  private finishers: {
    resolve(result: RunnerResult): void;
    reject(error: Error): void;
    progress(progress: RunnerProgress): void;
  }[] = [];

  run(
    spec: RunnerTestSpec,
    onProgress: (progress: RunnerProgress) => void,
    signal: AbortSignal,
  ): Promise<RunnerResult> {
    this.specs.push(spec);
    return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      this.finishers.push({ resolve, reject, progress: onProgress });
    });
  }

  progress(progress: RunnerProgress): void {
    this.finishers.at(-1)?.progress(progress);
  }

  finish(result: Partial<RunnerResult> = {}): void {
    this.finishers.shift()?.resolve({
      downloadBps: 250_000_000,
      uploadBps: 40_000_000,
      latencyMs: 12,
      jitterMs: 1.5,
      server: 'Accra',
      publicIp: null,
      ...result,
    });
  }

  fail(message: string): void {
    this.finishers.shift()?.reject(new Error(message));
  }

  async dispose(): Promise<void> {
    this.disposed = true;
  }
}

export interface SentEvent {
  windowId: number;
  channel: EventChannel;
  payload: unknown;
}

/** Runs the speed main module against a fake registry, database, net-host and runner. */
export class Harness {
  readonly database = memoryDatabase();
  readonly settings = new MemorySettings();
  readonly clock = new FakeClock();
  readonly runner = new FakeRunner();
  host: FakeNetHost | null = null;
  readonly events: SentEvent[] = [];
  readonly closeListeners: ((windowId: number) => void)[] = [];
  readonly written = new Map<string, string>();
  readonly main: SpeedMain;
  windows = [1, 2];
  battery = false;
  savePath: string | null = '/tmp/out.csv';
  runnersCreated = 0;
  private readonly handlers = new Map<
    string,
    (request: unknown, sender: { windowId: number }) => unknown
  >();
  private readonly ready: (() => void | Promise<void>)[] = [];
  private ids = 0;

  constructor(deps: Partial<SpeedMainDeps> = {}) {
    const registry: MainRegistry = {
      handle: (channel, handler) => {
        this.handlers.set(channel, handler as never);
      },
      send: (windowId, channel, payload) => {
        this.events.push({ windowId, channel, payload: eventChannels[channel].parse(payload) });
      },
      registerSetting: (definition) => {
        if (!this.settings.values.has(definition.key)) {
          this.settings.values.set(definition.key, definition.defaultValue);
        }
      },
      sendPort: () => false,
      registerMigrations: () => undefined,
      onReady: (listener) => {
        this.ready.push(listener);
      },
      onShutdown: () => undefined,
      provide: () => undefined,
      service: ((name: string) => {
        if (name === 'database') return this.database.db;
        if (name === 'settings') return this.settings;
        throw new Error(`No module provides the service: ${name}`);
      }) as MainRegistry['service'],
    };
    this.main = registerSpeedMain(registry, {
      createRunner: () => {
        this.runnersCreated += 1;
        return this.runner;
      },
      createNetHost: (onSamples) => {
        this.host = new FakeNetHost(onSamples);
        return this.host;
      },
      windowIds: () => this.windows,
      onWindowClosed: (listener) => this.closeListeners.push(listener),
      saveCsvPath: async () => this.savePath,
      isOnBatteryPower: () => this.battery,
      now: this.clock.now,
      timers: this.clock,
      newId: () => `id-${(this.ids += 1)}`,
      writeFile: async (path, data) => {
        this.written.set(path, data);
      },
      ...deps,
    });
  }

  /** The net-host fake, created on first use. */
  get netHost(): FakeNetHost {
    if (!this.host) throw new Error('net-host was not started');
    return this.host;
  }

  async start(): Promise<void> {
    for (const listener of this.ready) await listener();
    await flush();
  }

  async invoke<C extends InvokeChannel>(
    channel: C,
    request: InvokeRequest<C>,
    windowId = 1,
  ): Promise<InvokeResponse<C>> {
    const handler = this.handlers.get(channel);
    if (!handler) throw new Error(`No handler for ${channel}`);
    const parsed = invokeChannels[channel].request.parse(request);
    const result = await handler(parsed, { windowId });
    return invokeChannels[channel].response.parse(result) as InvokeResponse<C>;
  }

  eventsOn<C extends EventChannel>(channel: C, windowId?: number): EventPayload<C>[] {
    return this.events
      .filter(
        (event) =>
          event.channel === channel && (windowId === undefined || event.windowId === windowId),
      )
      .map((event) => event.payload as EventPayload<C>);
  }

  closeWindow(windowId: number): void {
    for (const listener of this.closeListeners) listener(windowId);
  }

  async dispose(): Promise<void> {
    await this.main.shutdown();
    this.database.close();
  }
}
