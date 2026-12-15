import type { FoundHost, HostEvent, RunningPhase, ScanRequestMessage } from './protocol';
import { runScan, type ScanProbes } from './scan-job';

/** Host updates and progress are posted to main at most this often. */
export const POST_INTERVAL_MS = 100;

export interface ServiceTimers {
  set(callback: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimers: ServiceTimers = {
  set: (callback, ms) => setTimeout(callback, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

interface RunningScan {
  readonly scanId: string;
  readonly controller: AbortController;
  readonly finished: Promise<void>;
}

/**
 * The scan-host side: runs one scan at a time and posts progress and hosts
 * to main in batches. Probes are passed in, so tests run it without a network.
 */
export class ScanHostService {
  private running: RunningScan | null = null;

  constructor(
    private readonly post: (event: HostEvent) => void,
    private readonly probes: () => Promise<ScanProbes>,
    private readonly timers: ServiceTimers = realTimers,
  ) {}

  handle(request: ScanRequestMessage): void {
    if (request.type === 'scan:start') this.start(request.scanId, request.job);
    else if (request.type === 'scan:cancel') {
      if (this.running?.scanId === request.scanId) this.running.controller.abort();
    }
  }

  /** Cancels the running scan and waits for it to end. */
  async shutdown(): Promise<void> {
    const running = this.running;
    if (!running) return;
    running.controller.abort();
    await running.finished;
  }

  private start(
    scanId: string,
    job: Extract<ScanRequestMessage, { type: 'scan:start' }>['job'],
  ): void {
    if (this.running) {
      this.post({ type: 'error', message: 'A scan is already running' });
      return;
    }
    const controller = new AbortController();
    const pending = new Map<number, FoundHost>();
    let progress: Extract<HostEvent, { type: 'progress' }> | null = null;
    let timer: unknown = null;
    let lastPhase: RunningPhase | null = null;

    const flush = (): void => {
      if (timer !== null) this.timers.clear(timer);
      timer = null;
      if (pending.size > 0) {
        this.post({ type: 'hosts', scanId, hosts: [...pending.values()] });
        pending.clear();
      }
      if (progress) this.post(progress);
      progress = null;
    };
    const schedule = (): void => {
      timer ??= this.timers.set(flush, POST_INTERVAL_MS);
    };

    const finished = (async (): Promise<void> => {
      try {
        const outcome = await runScan(job, await this.probes(), controller.signal, {
          progress: (phase, done, total, permissionDenied) => {
            progress = { type: 'progress', scanId, phase, done, total, permissionDenied };
            // A new phase goes out at once, so main never misses one.
            if (phase !== lastPhase) {
              lastPhase = phase;
              flush();
            } else schedule();
          },
          host: (host) => {
            pending.set(host.ip, host);
            schedule();
          },
        });
        flush();
        this.post({ type: 'finished', scanId, outcome });
      } catch (error) {
        controller.abort();
        flush();
        const message = error instanceof Error ? error.message : String(error);
        console.error('scan-host: scan failed:', message);
        this.post({
          type: 'finished',
          scanId,
          outcome: 'error',
          message: 'The scan stopped because of an internal error.',
        });
      } finally {
        this.running = null;
      }
    })();
    this.running = { scanId, controller, finished };
  }
}
