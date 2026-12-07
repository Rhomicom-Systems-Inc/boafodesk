import type { LiveSample } from '@kentedesk/contracts';

/** Live samples are kept in memory for this long (decision 0012 item 8). */
export const LIVE_WINDOW_MS = 5 * 60_000;

export interface LiveFeedDeps {
  readonly now: () => number;
  readonly newId: () => string;
  /** Called with true when the first subscription starts and false when the last one ends. */
  readonly setActive: (active: boolean) => void;
  readonly send: (windowId: number, samples: LiveSample[]) => void;
}

/**
 * Who wants live samples, and the last five minutes of them. Counters are
 * read only while at least one subscription exists.
 */
export class LiveFeed {
  private readonly subscriptions = new Map<string, number>();
  private samples: LiveSample[] = [];

  constructor(private readonly deps: LiveFeedDeps) {}

  get active(): boolean {
    return this.subscriptions.size > 0;
  }

  subscribe(windowId: number): { subscriptionId: string; samples: LiveSample[] } {
    const subscriptionId = this.deps.newId();
    const wasActive = this.active;
    this.subscriptions.set(subscriptionId, windowId);
    if (!wasActive) this.deps.setActive(true);
    this.trim(this.deps.now());
    return { subscriptionId, samples: [...this.samples] };
  }

  /** Ignores ids that are unknown or belong to another window. */
  unsubscribe(subscriptionId: string, windowId: number): void {
    if (this.subscriptions.get(subscriptionId) !== windowId) return;
    this.subscriptions.delete(subscriptionId);
    if (!this.active) this.deps.setActive(false);
  }

  windowClosed(windowId: number): void {
    const wasActive = this.active;
    for (const [id, owner] of this.subscriptions) {
      if (owner === windowId) this.subscriptions.delete(id);
    }
    if (wasActive && !this.active) this.deps.setActive(false);
  }

  add(samples: readonly LiveSample[]): void {
    if (samples.length === 0) return;
    this.samples.push(...samples);
    this.trim(Math.max(this.deps.now(), samples[samples.length - 1]?.t ?? 0));
    const windows = new Set(this.subscriptions.values());
    for (const windowId of windows) this.deps.send(windowId, [...samples]);
  }

  clear(): void {
    this.subscriptions.clear();
    this.samples = [];
  }

  private trim(now: number): void {
    const since = now - LIVE_WINDOW_MS;
    const first = this.samples.findIndex((sample) => sample.t >= since);
    this.samples = first < 0 ? [] : this.samples.slice(first);
  }
}
