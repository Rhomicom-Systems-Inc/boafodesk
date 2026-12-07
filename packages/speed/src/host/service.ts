import { RateMeter } from './counters';
import { createPlatform, type NetHostPlatform } from './platform';
import type { HostEvent, HostRequest } from './protocol';

export interface NetHostOptions {
  readonly platform?: NetHostPlatform;
  readonly now?: () => number;
  readonly intervalMs?: number;
}

const SAMPLE_INTERVAL_MS = 1_000;

/** Error messages sent to main stay short and never carry command output. */
const describe = (error: unknown): string =>
  (error instanceof Error ? error.name : 'Error').slice(0, 64);

/** Runs inside net-host: live counters, network probes and metered detection. */
export class NetHostService {
  private readonly platform: NetHostPlatform;
  private readonly now: () => number;
  private readonly intervalMs: number;
  private readonly meter = new RateMeter();
  private timer: ReturnType<typeof setInterval> | null = null;
  private reading = false;
  /** One error per failure streak, not one a second. */
  private failing = false;

  constructor(
    private readonly emit: (event: HostEvent) => void,
    options: NetHostOptions = {},
  ) {
    this.platform = options.platform ?? createPlatform();
    this.now = options.now ?? Date.now;
    this.intervalMs = options.intervalMs ?? SAMPLE_INTERVAL_MS;
  }

  handle(request: Exclude<HostRequest, { type: 'shutdown' }>): void {
    switch (request.type) {
      case 'sample:start':
        this.startSampling();
        return;
      case 'sample:stop':
        this.stopSampling();
        return;
      case 'network:probe':
        this.platform.prober.probe().then(
          (probe) => this.emit({ type: 'network', id: request.id, probe }),
          (error: unknown) =>
            this.emit({
              type: 'error',
              id: request.id,
              message: `Network probe failed: ${describe(error)}`,
            }),
        );
        return;
    }
  }

  async shutdown(): Promise<void> {
    this.stopSampling();
    this.platform.dispose();
  }

  private startSampling(): void {
    if (this.timer) return;
    this.meter.reset();
    this.timer = setInterval(() => void this.sample(), this.intervalMs);
    void this.sample();
  }

  private stopSampling(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Skips a tick while the previous read is still running, e.g. a slow first PowerShell start. */
  private async sample(): Promise<void> {
    if (this.reading) return;
    this.reading = true;
    try {
      const counters = await this.platform.counters.read();
      if (!this.timer) return;
      const sample = this.meter.update(counters, this.now());
      this.failing = false;
      if (sample) this.emit({ type: 'samples', samples: [sample] });
    } catch (error) {
      if (!this.failing) {
        this.emit({ type: 'error', message: `Counter read failed: ${describe(error)}` });
      }
      this.failing = true;
    } finally {
      this.reading = false;
    }
  }
}
