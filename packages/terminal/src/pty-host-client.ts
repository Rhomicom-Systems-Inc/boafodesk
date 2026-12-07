import { utilityProcess, type UtilityProcess } from 'electron';
import { isHostEvent, type HostEvent, type HostRequest } from './protocol';

type SpawnRequest = Extract<HostRequest, { type: 'spawn' }>;

interface PendingSpawn {
  resolve(pid: number): void;
  reject(error: Error): void;
}

/** At most this many unexpected restarts within RESTART_WINDOW_MS. */
const MAX_RESTARTS = 3;
const RESTART_WINDOW_MS = 60_000;
const STOP_GRACE_MS = 1_000;

/**
 * Starts the pty-host utility process, sends it requests and passes its
 * events on. Restarts it after a crash, a bounded number of times.
 */
export class PtyHostClient {
  private child: UtilityProcess | null = null;
  private readonly pending = new Map<string, PendingSpawn>();
  private restarts: number[] = [];
  private stopping = false;

  constructor(
    private readonly modulePath: string,
    private readonly onEvent: (event: HostEvent) => void,
    /** Called when the process ended without being asked to. Its sessions are gone. */
    private readonly onCrash: () => void,
  ) {}

  start(): void {
    if (this.child || this.stopping) return;
    const child = utilityProcess.fork(this.modulePath, [], {
      serviceName: 'Kentedesk pty host',
      stdio: 'inherit',
    });
    this.child = child;
    child.on('message', (message: unknown) => this.receive(message));
    child.on('exit', (code) => {
      if (this.child !== child) return;
      this.child = null;
      this.failPending(new Error(`pty host exited with code ${code}`));
      if (this.stopping) return;
      this.onCrash();
      const now = Date.now();
      this.restarts = this.restarts.filter((t) => now - t < RESTART_WINDOW_MS);
      if (this.restarts.length >= MAX_RESTARTS) {
        console.error('pty host keeps crashing; not restarting it');
        return;
      }
      this.restarts.push(now);
      this.start();
    });
  }

  get running(): boolean {
    return this.child !== null;
  }

  /** Spawns a pty and resolves with its process id. */
  spawn(request: SpawnRequest): Promise<number> {
    if (!this.child) this.start();
    const child = this.child;
    if (!child) return Promise.reject(new Error('pty host is not running'));
    return new Promise<number>((resolve, reject) => {
      this.pending.set(request.id, { resolve, reject });
      child.postMessage(request);
    });
  }

  send(request: Exclude<HostRequest, SpawnRequest>): void {
    this.child?.postMessage(request);
  }

  /** Kills every session, then the process itself. Does not restart it. */
  async stop(): Promise<void> {
    this.stopping = true;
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

  private receive(message: unknown): void {
    if (!isHostEvent(message)) {
      console.error('pty host sent a malformed message');
      return;
    }
    if (message.type === 'spawned' || message.type === 'spawnError') {
      const waiter = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.type === 'spawned') waiter?.resolve(message.pid);
      else waiter?.reject(new Error(message.message));
      return;
    }
    this.onEvent(message);
  }

  private failPending(error: Error): void {
    for (const waiter of this.pending.values()) waiter.reject(error);
    this.pending.clear();
  }
}
