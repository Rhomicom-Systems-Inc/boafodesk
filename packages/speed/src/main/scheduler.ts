import type { SchedulerSkipReason, SchedulerStatus } from '@boafodesk/contracts';

export interface Timers {
  set(callback: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export const realTimers: Timers = {
  set: (callback, ms) => {
    const handle = setTimeout(callback, ms);
    // Never keeps the app alive on its own.
    handle.unref?.();
    return handle;
  },
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface SchedulerDeps {
  readonly now: () => number;
  readonly timers: Timers;
  /** speed.scheduleMinutes: 0 is off. */
  readonly intervalMinutes: () => number;
  /** Starts a scheduled test, or says why not. Resolves with null when a test started. */
  readonly attempt: () => Promise<SchedulerSkipReason | null>;
  readonly onStatus: (status: SchedulerStatus) => void;
}

/**
 * Runs a test every speed.scheduleMinutes while the app runs. The first run
 * is one interval after start, not at launch. A changed interval counts from
 * the moment it changed.
 */
export class Scheduler {
  private timer: unknown = null;
  private running = false;
  private stopped = true;
  private state: SchedulerStatus = {
    enabled: false,
    nextRunAt: null,
    lastRunAt: null,
    lastSkip: null,
  };

  constructor(private readonly deps: SchedulerDeps) {}

  status(): SchedulerStatus {
    return this.state;
  }

  start(): void {
    this.stopped = false;
    this.reschedule();
  }

  /** Re-reads the interval and plans the next run from now. */
  reschedule(): void {
    if (this.stopped) return;
    this.clearTimer();
    const minutes = this.deps.intervalMinutes();
    if (!(minutes > 0)) {
      this.update({ enabled: false, nextRunAt: null });
      return;
    }
    const ms = minutes * 60_000;
    this.update({ enabled: true, nextRunAt: this.deps.now() + ms });
    this.timer = this.deps.timers.set(() => void this.fire(), ms);
  }

  stop(): void {
    this.stopped = true;
    this.clearTimer();
  }

  private async fire(): Promise<void> {
    this.timer = null;
    if (this.running || this.stopped) return;
    this.running = true;
    const at = this.deps.now();
    try {
      const skip = await this.deps.attempt();
      this.update(skip === null ? { lastRunAt: at } : { lastSkip: { at, reason: skip } });
    } catch (error) {
      console.error(
        'speed: scheduled test could not start:',
        error instanceof Error ? error.message : error,
      );
    } finally {
      this.running = false;
    }
    this.reschedule();
  }

  private update(change: Partial<SchedulerStatus>): void {
    this.state = { ...this.state, ...change };
    this.deps.onStatus(this.state);
  }

  private clearTimer(): void {
    if (this.timer !== null) this.deps.timers.clear(this.timer);
    this.timer = null;
  }
}
