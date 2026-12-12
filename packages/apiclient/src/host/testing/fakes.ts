import type { Clock, Transport, TransportRequest, TransportResponse } from '../transport';

/** A clock whose time moves and whose timers fire only when the test says so. */
export class ManualClock implements Clock {
  time = 0;
  private readonly timers = new Map<number, { at: number; callback: () => void }>();
  private next = 1;

  now(): number {
    return this.time;
  }
  setTimeout(callback: () => void, ms: number): unknown {
    const id = this.next++;
    this.timers.set(id, { at: this.time + ms, callback });
    return id;
  }
  clearTimeout(handle: unknown): void {
    this.timers.delete(handle as number);
  }
  /** Moves time on and fires the timers that are due. */
  advance(ms: number): void {
    this.time += ms;
    for (const [id, timer] of [...this.timers]) {
      if (timer.at <= this.time) {
        this.timers.delete(id);
        timer.callback();
      }
    }
  }
  get pending(): number {
    return this.timers.size;
  }
}

export interface FakeReply {
  status: number;
  statusText?: string;
  headers?: Array<[string, string]>;
  /** Chunks of the body, or a generator for bodies that stall or fail. */
  body?: Uint8Array[] | (() => AsyncIterable<Uint8Array>);
}

export type FakeHandler = (
  request: TransportRequest,
) => FakeReply | Error | Promise<FakeReply | Error>;

/** A transport that answers from a handler and records every request. */
export class FakeTransport implements Transport {
  readonly sent: TransportRequest[] = [];
  discarded = 0;

  constructor(private readonly handler: FakeHandler) {}

  async send(request: TransportRequest, signal: AbortSignal): Promise<TransportResponse> {
    this.sent.push(request);
    const reply = await this.handler(request);
    if (reply instanceof Error) throw reply;
    if (signal.aborted) throw new Error('aborted');
    const body = reply.body;
    return {
      status: reply.status,
      statusText: reply.statusText ?? '',
      headers: reply.headers ?? [],
      body:
        typeof body === 'function'
          ? body()
          : (async function* () {
              for (const chunk of body ?? []) yield chunk;
            })(),
      discard: () => {
        this.discarded += 1;
      },
    };
  }
}

export const text = (value: string): Uint8Array => new TextEncoder().encode(value);

/** A body generator that never yields until stop() is called. */
export function stalledBody(): { body: () => AsyncIterable<Uint8Array>; stop: () => void } {
  let release: () => void = () => undefined;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    body: async function* () {
      yield text('first');
      await waiting;
    },
    stop: () => release(),
  };
}

/** Lets pending promise callbacks run. */
export async function settle(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
}
