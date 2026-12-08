import { hostEventSchema, type HostEvent, type HostRequest, type ScanJob } from '../host/protocol';

/** The part of Electron's UtilityProcess the client uses. Faked in tests. */
export interface HostProcess {
  postMessage(message: HostRequest): void;
  onMessage(listener: (message: unknown) => void): void;
  onExit(listener: (code: number) => void): void;
  kill(): void;
}

export type ForkHost = () => HostProcess;

export interface ClientTimers {
  set(callback: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

/** Events of one scan, as scan-host sent them. "finished" is always the last. */
export type ScanEventListener = (
  event:
    Exclude<HostEvent, { type: 'error' }> | { type: 'finished'; outcome: 'error'; message: string },
) => void;

/** What the netscan main module needs from scan-host. */
export interface ScanHostLink {
  /** Starts a scan. Throws when scan-host cannot be started. */
  start(scanId: string, job: ScanJob, listener: ScanEventListener): void;
  cancel(scanId: string): void;
  stop(): Promise<void>;
}

/** scan-host stops after this long without a scan. */
export const IDLE_STOP_MS = 30_000;
/** At most this many crashes within CRASH_WINDOW_MS before starting again is refused. */
export const MAX_CRASHES = 3;
const CRASH_WINDOW_MS = 60_000;
const STOP_GRACE_MS = 1_000;

/**
 * Starts the scan-host utility process when a scan starts and stops it after
 * IDLE_STOP_MS without one. A crash ends the running scan with an error; the
 * next scan starts a new process, unless it crashed MAX_CRASHES times lately.
 */
export class ScanHostClient implements ScanHostLink {
  private child: HostProcess | null = null;
  private scan: { scanId: string; listener: ScanEventListener } | null = null;
  private crashes: number[] = [];
  private idleTimer: unknown = null;
  private stopping = false;
  /** Children asked to exit, with what to do once they have. */
  private readonly leaving = new Map<HostProcess, () => void>();

  constructor(
    private readonly fork: ForkHost,
    private readonly timers: ClientTimers,
    private readonly now: () => number = Date.now,
  ) {}

  start(scanId: string, job: ScanJob, listener: ScanEventListener): void {
    if (this.scan) throw new Error('A scan is already running');
    const child = this.ensureChild();
    this.clearIdle();
    this.scan = { scanId, listener };
    child.postMessage({ type: 'scan:start', scanId, job });
  }

  cancel(scanId: string): void {
    if (this.scan?.scanId === scanId) this.child?.postMessage({ type: 'scan:cancel', scanId });
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.clearIdle();
    this.endScan('The scan was stopped because the app is closing.');
    await this.shutdownChild();
  }

  private ensureChild(): HostProcess {
    if (this.child) return this.child;
    if (this.stopping) throw new Error('The scanner is shutting down');
    const now = this.now();
    this.crashes = this.crashes.filter((at) => now - at < CRASH_WINDOW_MS);
    if (this.crashes.length >= MAX_CRASHES) {
      throw new Error('The scan process keeps stopping. Try again in a minute.');
    }
    const child = this.fork();
    this.child = child;
    child.onMessage((message) => this.receive(child, message));
    child.onExit((code) => {
      const left = this.leaving.get(child);
      if (left) {
        this.leaving.delete(child);
        left();
        return;
      }
      if (this.child !== child) return;
      this.child = null;
      this.clearIdle();
      this.crashes.push(this.now());
      console.error(`netscan: scan-host exited with code ${code}`);
      this.endScan('The scan process stopped unexpectedly.');
    });
    return child;
  }

  private receive(child: HostProcess, message: unknown): void {
    if (child !== this.child) return;
    const parsed = hostEventSchema.safeParse(message);
    if (!parsed.success) {
      console.error('netscan: scan-host sent a malformed message');
      return;
    }
    const event = parsed.data;
    if (event.type === 'error') {
      console.error('netscan: scan-host:', event.message);
      return;
    }
    const scan = this.scan;
    if (!scan || event.scanId !== scan.scanId) return;
    if (event.type === 'finished') {
      this.scan = null;
      this.scheduleIdle();
    }
    scan.listener(event);
  }

  private endScan(message: string): void {
    const scan = this.scan;
    if (!scan) return;
    this.scan = null;
    scan.listener({ type: 'finished', scanId: scan.scanId, outcome: 'error', message });
  }

  private scheduleIdle(): void {
    this.clearIdle();
    this.idleTimer = this.timers.set(() => {
      this.idleTimer = null;
      if (!this.scan) void this.shutdownChild();
    }, IDLE_STOP_MS);
  }

  private clearIdle(): void {
    if (this.idleTimer !== null) this.timers.clear(this.idleTimer);
    this.idleTimer = null;
  }

  /** Asks the child to exit, and kills it if it has not within STOP_GRACE_MS. */
  private shutdownChild(): Promise<void> {
    const child = this.child;
    if (!child) return Promise.resolve();
    // Detached at once, so a scan that starts meanwhile gets a new process.
    this.child = null;
    return new Promise((resolve) => {
      const grace = this.timers.set(() => {
        this.leaving.delete(child);
        child.kill();
        resolve();
      }, STOP_GRACE_MS);
      this.leaving.set(child, () => {
        this.timers.clear(grace);
        resolve();
      });
      child.postMessage({ type: 'shutdown' });
    });
  }
}
