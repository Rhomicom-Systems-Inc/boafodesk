import type {
  EventChannel,
  EventPayload,
  InvokeChannel,
  InvokeRequest,
  InvokeResponse,
  BoafodeskApi,
  SettingsAccess,
  SpeedHistory,
  SpeedNetwork,
  SpeedProviderInfo,
} from '@boafodesk/contracts';
import type { PlotHandle, PlotSpec } from './plot';

type Handler = (request: unknown) => unknown;

/** A BoafodeskApi for renderer tests: records calls and answers from handlers. */
export class FakeApi implements BoafodeskApi {
  readonly windowId = 1;
  platform = 'linux';
  readonly calls: { channel: InvokeChannel; request: unknown }[] = [];
  private readonly handlers = new Map<string, Handler>();
  private readonly listeners = new Map<string, Set<(payload: never) => void>>();
  droppedPaths: string[] = [];

  handle<C extends InvokeChannel>(
    channel: C,
    handler: (request: InvokeRequest<C>) => InvokeResponse<C> | Promise<InvokeResponse<C>>,
  ): void {
    this.handlers.set(channel, handler as Handler);
  }

  invoke<C extends InvokeChannel>(
    channel: C,
    ...args: InvokeRequest<C> extends void ? [] : [request: InvokeRequest<C>]
  ): Promise<InvokeResponse<C>> {
    const request = args[0];
    this.calls.push({ channel, request });
    const handler = this.handlers.get(channel);
    if (!handler) return Promise.resolve(undefined as InvokeResponse<C>);
    try {
      return Promise.resolve(handler(request) as InvokeResponse<C>);
    } catch (error) {
      return Promise.reject(error);
    }
  }

  on<C extends EventChannel>(channel: C, listener: (payload: EventPayload<C>) => void): () => void {
    const set = this.listeners.get(channel) ?? new Set();
    set.add(listener as (payload: never) => void);
    this.listeners.set(channel, set);
    return () => set.delete(listener as (payload: never) => void);
  }

  emit<C extends EventChannel>(channel: C, payload: EventPayload<C>): void {
    for (const listener of this.listeners.get(channel) ?? []) {
      (listener as (payload: EventPayload<C>) => void)(payload);
    }
  }

  listenerCount(channel: EventChannel): number {
    return this.listeners.get(channel)?.size ?? 0;
  }

  grantDroppedFiles(): Promise<string[]> {
    return Promise.resolve(this.droppedPaths);
  }

  requests<C extends InvokeChannel>(channel: C): InvokeRequest<C>[] {
    return this.calls
      .filter((call) => call.channel === channel)
      .map((call) => call.request as InvokeRequest<C>);
  }
}

/** Lets pending promise callbacks run. */
export const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

export const translate = (key: string, values?: Record<string, string | number>): string =>
  values ? `${key} ${JSON.stringify(values)}` : key;

/**
 * The tab context's translator, as the workbench builds it: a key without a
 * namespace falls back to the tab kind id, which has no strings. So only
 * "speed:" keys resolve.
 */
export const tabTranslate = (key: string, values?: Record<string, string | number>): string =>
  key.startsWith('speed:') ? translate(key.slice('speed:'.length), values) : `missing:${key}`;

/** In-memory settings with the speed defaults. */
export class FakeSettings implements SettingsAccess {
  readonly values = new Map<string, unknown>([
    ['speed.provider', 'cloudflare'],
    ['speed.libreSpeedUrl', ''],
    ['speed.scheduleMinutes', 60],
    ['speed.skipOnBattery', true],
    ['speed.skipOnMetered', true],
    ['speed.dashboardOnStartup', true],
    ['speed.recordPublicIp', false],
  ]);
  readonly sets: [string, unknown][] = [];
  private readonly listeners = new Map<string, Set<(value: unknown) => void>>();

  get<T>(key: string): T {
    return this.values.get(key) as T;
  }

  set(key: string, value: unknown): Promise<void> {
    this.sets.push([key, value]);
    this.values.set(key, value);
    for (const listener of this.listeners.get(key) ?? []) listener(value);
    return Promise.resolve();
  }

  onChange(key: string, listener: (value: unknown) => void): () => void {
    const set = this.listeners.get(key) ?? new Set();
    set.add(listener);
    this.listeners.set(key, set);
    return () => set.delete(listener);
  }
}

export const network = (id: string, overrides: Partial<SpeedNetwork> = {}): SpeedNetwork => ({
  id,
  kind: 'wifi',
  name: null,
  detectedLabel: 'HomeWifi',
  metered: 'auto',
  detectedMetered: false,
  lastSeenAt: 1,
  ...overrides,
});

export function history(count: number, start = 1_700_000_000_000, step = 3_600_000): SpeedHistory {
  const column = <T>(make: (i: number) => T): T[] =>
    Array.from({ length: count }, (_, i) => make(i));
  return {
    id: column((i) => i + 1),
    startedAt: column((i) => start + i * step),
    provider: column(() => 'cloudflare' as const),
    networkId: column(() => 'n1'),
    trigger: column(() => 'scheduled' as const),
    downloadBps: column((i) => (i % 17 === 0 ? null : 100e6 + (i % 50) * 1e6)),
    uploadBps: column((i) => 20e6 + (i % 10) * 1e6),
    latencyMs: column((i) => 10 + (i % 7)),
    jitterMs: column(() => 2),
    server: column(() => null),
    publicIp: column(() => null),
  };
}

export const disabledResponse: SpeedProviderInfo[] = [
  { id: 'cloudflare', consented: true, available: true },
  { id: 'mlab', consented: false, available: true },
  { id: 'librespeed', consented: false, available: false },
];

/** A chart that records what it was given. */
export class FakePlot implements PlotHandle {
  data: { x: readonly number[]; series: readonly (readonly (number | null)[])[] } | null = null;
  setDataCalls = 0;
  destroyed = false;
  constructor(readonly spec: PlotSpec) {}
  setData(x: readonly number[], series: readonly (readonly (number | null)[])[]): void {
    this.setDataCalls += 1;
    this.data = { x, series };
  }
  resize(): void {}
  destroy(): void {
    this.destroyed = true;
  }
}
