import { describe, expect, it } from 'vitest';
import { AbortedError, ProbeLimiter, type LimiterClock } from './limiter';

/** A clock the test moves by hand. */
class ManualClock implements LimiterClock {
  time = 0;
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
  async advance(ms: number): Promise<void> {
    const end = this.time + ms;
    for (;;) {
      const due = [...this.timers.entries()]
        .filter(([, t]) => t.at <= end)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      this.timers.delete(due[0]);
      this.time = due[1].at;
      due[1].callback();
      await settle();
    }
    this.time = end;
    await settle();
  }
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

/** A probe the test finishes by hand. */
function gate(): { promise: Promise<void>; open(): void } {
  let open = (): void => undefined;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

describe('ProbeLimiter', () => {
  it('never runs more than the concurrency at once', async () => {
    const clock = new ManualClock();
    const limiter = new ProbeLimiter(2, 1000, clock);
    const signal = new AbortController().signal;
    const gates = [gate(), gate(), gate()];
    let started = 0;
    const runs = gates.map((g) =>
      limiter.run(signal, async () => {
        started += 1;
        await g.promise;
      }),
    );
    await settle();
    expect(started).toBe(2);
    expect(limiter.inFlight).toBe(2);
    gates[0]?.open();
    await settle();
    expect(started).toBe(3);
    gates[1]?.open();
    gates[2]?.open();
    await Promise.all(runs);
    expect(limiter.inFlight).toBe(0);
  });

  it('starts probes at the configured rate after a small burst', async () => {
    const clock = new ManualClock();
    const limiter = new ProbeLimiter(100, 20, clock);
    const signal = new AbortController().signal;
    let started = 0;
    const runs = Array.from({ length: 12 }, () =>
      limiter.run(signal, async () => {
        started += 1;
      }),
    );
    await settle();
    // The bucket holds a tenth of a second: 2 tokens at 20 per second.
    expect(started).toBe(2);
    await clock.advance(500);
    expect(started).toBe(12);
    await Promise.all(runs);
  });

  it('rejects waiting probes when the signal aborts, and runs nothing more', async () => {
    const clock = new ManualClock();
    const limiter = new ProbeLimiter(1, 1000, clock);
    const controller = new AbortController();
    const first = gate();
    let ran = 0;
    const running = limiter.run(controller.signal, async () => {
      ran += 1;
      await first.promise;
    });
    const waiting = limiter.run(controller.signal, async () => {
      ran += 1;
    });
    await settle();
    controller.abort();
    await expect(waiting).rejects.toBeInstanceOf(AbortedError);
    first.open();
    await running;
    await expect(limiter.run(controller.signal, async () => 1)).rejects.toBeInstanceOf(
      AbortedError,
    );
    expect(ran).toBe(1);
    limiter.dispose();
  });

  it('frees the slot when a probe throws', async () => {
    const limiter = new ProbeLimiter(1, 1000, new ManualClock());
    const signal = new AbortController().signal;
    await expect(
      limiter.run(signal, async () => Promise.reject(new Error('boom'))),
    ).rejects.toThrow('boom');
    expect(await limiter.run(signal, async () => 'next')).toBe('next');
  });
});
