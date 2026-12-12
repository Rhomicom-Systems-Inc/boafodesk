import type {
  BoafodeskApi,
  EventChannel,
  EventPayload,
  InvokeChannel,
  InvokeRequest,
  InvokeResponse,
} from '@boafodesk/contracts';

type Handler = (request: unknown) => unknown;

/** A BoafodeskApi for renderer tests: records calls and answers from handlers. */
export class FakeApi implements BoafodeskApi {
  readonly windowId = 1;
  platform = 'linux';
  readonly calls: { channel: InvokeChannel; request: unknown }[] = [];
  private readonly handlers = new Map<string, Handler>();
  private readonly listeners = new Map<string, Set<(payload: never) => void>>();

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
    return Promise.resolve([]);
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

/** A MessagePort stand-in that records what the tab posts and lets a test deliver messages. */
export class FakePort {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onmessageerror: ((event: unknown) => void) | null = null;
  readonly posted: { message: unknown; transfer: unknown }[] = [];
  closed = false;

  postMessage(message: unknown, transfer?: unknown): void {
    this.posted.push({ message, transfer });
  }

  close(): void {
    this.closed = true;
  }

  deliver(data: unknown): void {
    this.onmessage?.({ data });
  }

  asPort(): MessagePort {
    return this as unknown as MessagePort;
  }
}
