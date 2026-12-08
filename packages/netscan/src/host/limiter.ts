/** Timer functions, injected so tests can drive time. */
export interface LimiterClock {
  now(): number;
  set(callback: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export const realClock: LimiterClock = {
  now: () => performance.now(),
  set: (callback, ms) => setTimeout(callback, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export class AbortedError extends Error {
  constructor() {
    super('The scan was cancelled');
    this.name = 'AbortError';
  }
}

interface Waiter {
  start(): void;
}

/**
 * One limit for every probe of a scan: at most `concurrency` in flight and
 * new ones started at `ratePerSecond` on average, from a token bucket that
 * holds a tenth of a second's worth so bursts stay small. Waiters start in
 * order. A cancelled signal rejects the waiters that have not started.
 */
export class ProbeLimiter {
  private readonly capacity: number;
  private tokens: number;
  private lastRefill: number;
  private active = 0;
  private readonly queue: Waiter[] = [];
  private timer: unknown = null;

  constructor(
    private readonly concurrency: number,
    private readonly ratePerSecond: number,
    private readonly clock: LimiterClock = realClock,
  ) {
    this.capacity = Math.max(1, Math.ceil(ratePerSecond / 10));
    this.tokens = this.capacity;
    this.lastRefill = clock.now();
  }

  /** Probes running now. */
  get inFlight(): number {
    return this.active;
  }

  /** Waits for a slot and a token, then runs `probe`. Rejects with AbortedError once `signal` aborts. */
  async run<T>(signal: AbortSignal, probe: () => Promise<T>): Promise<T> {
    await this.acquire(signal);
    try {
      return await probe();
    } finally {
      this.active -= 1;
      this.pump();
    }
  }

  private acquire(signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(new AbortedError());
    return new Promise((resolve, reject) => {
      const onAbort = (): void => {
        const index = this.queue.indexOf(waiter);
        if (index >= 0) this.queue.splice(index, 1);
        reject(new AbortedError());
      };
      const waiter: Waiter = {
        start: () => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        },
      };
      signal.addEventListener('abort', onAbort, { once: true });
      this.queue.push(waiter);
      this.pump();
    });
  }

  /** Stops the refill timer. Waiters left behind are rejected through their signals. */
  dispose(): void {
    if (this.timer !== null) this.clock.clear(this.timer);
    this.timer = null;
  }

  private refill(): void {
    const now = this.clock.now();
    const earned = ((now - this.lastRefill) * this.ratePerSecond) / 1000;
    this.tokens = Math.min(this.capacity, this.tokens + earned);
    this.lastRefill = now;
  }

  private pump(): void {
    if (this.timer !== null) return;
    this.refill();
    while (this.queue.length > 0 && this.active < this.concurrency) {
      if (this.tokens < 1) {
        const waitMs = Math.ceil(((1 - this.tokens) * 1000) / this.ratePerSecond);
        this.timer = this.clock.set(() => {
          this.timer = null;
          this.pump();
        }, waitMs);
        return;
      }
      this.tokens -= 1;
      this.active += 1;
      this.queue.shift()?.start();
    }
  }
}
