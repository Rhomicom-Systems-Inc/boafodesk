import type {
  EventChannel,
  EventPayload,
  InvokeChannel,
  InvokeRequest,
  InvokeResponse,
  BoafodeskApi,
  RemoteEntry,
} from '@boafodesk/contracts';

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

export const entry = (
  name: string,
  type: RemoteEntry['type'] = 'file',
  size = 10,
): RemoteEntry => ({
  name,
  type,
  size,
  mtimeMs: 0,
  mode: 0o644,
});

/** Lets pending promise callbacks run. */
export const flush = async (): Promise<void> => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

export const translate = (key: string, values?: Record<string, string | number>): string =>
  values ? `${key} ${JSON.stringify(values)}` : key;

export function key(target: Element, name: string, init: KeyboardEventInit = {}): void {
  target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, ...init }));
}

/** jsdom has no DataTransfer, so drag tests use this stand-in. */
export class FakeDataTransfer {
  private readonly data = new Map<string, string>();
  files: File[] = [];
  effectAllowed = 'none';
  dropEffect = 'none';
  get types(): string[] {
    return [...this.data.keys(), ...(this.files.length > 0 ? ['Files'] : [])];
  }
  setData(type: string, value: string): void {
    this.data.set(type, value);
  }
  getData(type: string): string {
    return this.data.get(type) ?? '';
  }
}

export function drag(target: Element, type: string, dataTransfer: FakeDataTransfer): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'dataTransfer', { value: dataTransfer });
  target.dispatchEvent(event);
  return event;
}
