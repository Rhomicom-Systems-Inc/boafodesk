import type {
  EventChannel,
  EventPayload,
  InvokeChannel,
  InvokeRequest,
  InvokeResponse,
  BoafodeskApi,
} from '@boafodesk/contracts';

type Handler = (request: never) => unknown;

/**
 * A stand-in for the preload API that keeps buffers in memory and knows
 * no files. Used by tests and by the spike hook, which run without main.
 * Handlers can be replaced per channel.
 */
export class MemoryApi implements BoafodeskApi {
  readonly windowId = 1;
  readonly platform = 'test';
  readonly buffers = new Map<string, { text: string; dirty: boolean }>();
  readonly calls: Array<{ channel: string; request: unknown }> = [];
  private readonly handlers = new Map<string, Handler>();
  private readonly listeners = new Map<string, Set<(payload: never) => void>>();

  constructor() {
    this.handle('buffer:get', ({ bufferId }) => this.buffers.get(bufferId) ?? null);
    this.handle('buffer:set', ({ bufferId, text, dirty }) => {
      this.buffers.set(bufferId, { text, dirty });
    });
    this.handle('buffer:delete', ({ bufferId }) => {
      this.buffers.delete(bufferId);
    });
    this.handle('file:watch', () => undefined);
    this.handle('file:unwatch', () => undefined);
    this.handle('theme:list', () => []);
  }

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
    if (!handler) return Promise.reject(new Error(`No handler for ${channel}`));
    try {
      return Promise.resolve(handler(request as never) as InvokeResponse<C>);
    } catch (error) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  on<C extends EventChannel>(channel: C, listener: (payload: EventPayload<C>) => void): () => void {
    let set = this.listeners.get(channel);
    if (!set) {
      set = new Set();
      this.listeners.set(channel, set);
    }
    const entry = listener as (payload: never) => void;
    set.add(entry);
    return () => set.delete(entry);
  }

  /** Sends an event as main would. */
  emit<C extends EventChannel>(channel: C, payload: EventPayload<C>): void {
    for (const listener of this.listeners.get(channel) ?? []) listener(payload as never);
  }

  grantDroppedFiles(): Promise<string[]> {
    return Promise.resolve([]);
  }
}
