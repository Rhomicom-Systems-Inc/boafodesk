import { randomUUID } from 'node:crypto';
import { utilityProcess, type UtilityProcess } from 'electron';
import type { LiveSample } from '@kentedesk/contracts';
import { hostEventSchema, type HostRequest, type NetworkProbe } from '../host/protocol';

/** What the speed main module needs from net-host. Faked in tests. */
export interface NetHostLink {
  /** Turns the once-a-second counter samples on or off. Survives restarts of the process. */
  setSampling(on: boolean): void;
  /** The network in use, or null when offline. Rejects on failure or timeout. */
  probe(): Promise<NetworkProbe | null>;
  stop(): Promise<void>;
}

export type CreateNetHost = (onSamples: (samples: LiveSample[]) => void) => NetHostLink;

/** At most this many unexpected restarts within RESTART_WINDOW_MS. */
const MAX_RESTARTS = 3;
const RESTART_WINDOW_MS = 60_000;
const STOP_GRACE_MS = 1_000;
const PROBE_TIMEOUT_MS = 20_000;

interface PendingProbe {
  resolve(probe: NetworkProbe | null): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Starts the net-host utility process on first use, sends it requests and
 * passes samples on. Restarts it after a crash, a bounded number of times.
 */
export class NetHostClient implements NetHostLink {
  private child: UtilityProcess | null = null;
  private readonly pending = new Map<string, PendingProbe>();
  private restarts: number[] = [];
  private stopping = false;
  private sampling = false;

  constructor(
    private readonly modulePath: string,
    private readonly onSamples: (samples: LiveSample[]) => void,
  ) {}

  setSampling(on: boolean): void {
    if (this.sampling === on) return;
    this.sampling = on;
    if (on) this.post({ type: 'sample:start' });
    else if (this.child) this.child.postMessage({ type: 'sample:stop' } satisfies HostRequest);
  }

  probe(): Promise<NetworkProbe | null> {
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Network probe timed out'));
      }, PROBE_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.post({ type: 'network:probe', id });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.failPending(new Error('net-host stopped'));
    const child = this.child;
    if (!child) return;
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    child.postMessage({ type: 'shutdown' } satisfies HostRequest);
    const timer = new Promise<'timeout'>((resolve) =>
      setTimeout(() => resolve('timeout'), STOP_GRACE_MS),
    );
    const result = await Promise.race([exited.then(() => 'exited' as const), timer]);
    if (result === 'timeout' && this.child === child) child.kill();
  }

  private post(request: HostRequest): void {
    if (!this.child) this.start();
    if (!this.child) throw new Error('net-host is not running');
    this.child.postMessage(request);
  }

  private start(): UtilityProcess | null {
    if (this.child || this.stopping) return this.child;
    const child = utilityProcess.fork(this.modulePath, [], {
      serviceName: 'Kentedesk net host',
      stdio: 'inherit',
    });
    this.child = child;
    child.on('message', (message: unknown) => this.receive(message));
    child.on('exit', (code) => {
      if (this.child !== child) return;
      this.child = null;
      this.failPending(new Error(`net-host exited with code ${code}`));
      if (this.stopping) return;
      const now = Date.now();
      this.restarts = this.restarts.filter((t) => now - t < RESTART_WINDOW_MS);
      if (this.restarts.length >= MAX_RESTARTS) {
        console.error('net-host keeps crashing; not restarting it');
        return;
      }
      this.restarts.push(now);
      // Only restart when someone is waiting for samples; probes start it on demand.
      if (this.sampling) this.start()?.postMessage({ type: 'sample:start' } satisfies HostRequest);
    });
    return child;
  }

  private receive(message: unknown): void {
    const parsed = hostEventSchema.safeParse(message);
    if (!parsed.success) {
      console.error('net-host sent a malformed message');
      return;
    }
    const event = parsed.data;
    if (event.type === 'samples') {
      this.onSamples(event.samples);
      return;
    }
    if (event.id === undefined) {
      if (event.type === 'error') console.error('net-host:', event.message);
      return;
    }
    const waiter = this.pending.get(event.id);
    if (!waiter) return;
    this.pending.delete(event.id);
    clearTimeout(waiter.timer);
    if (event.type === 'network') waiter.resolve(event.probe);
    else waiter.reject(new Error(event.message));
  }

  private failPending(error: Error): void {
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(error);
    }
    this.pending.clear();
  }
}
