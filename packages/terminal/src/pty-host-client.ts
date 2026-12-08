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
/** How long a foreground query waits before it answers "not busy". */
const FOREGROUND_TIMEOUT_MS = 1_000;

export interface Foreground {
  readonly busy: boolean;
  readonly name: string | null;
}

const NOT_BUSY: Foreground = { busy: false, name: null };

/**
 * Starts the pty-host utility process, sends it requests and passes its
 * events on. Restarts it after a crash, a bounded number of times.
 */
export class PtyHostClient {
  private child: UtilityProcess | null = null;
  private readonly pending = new Map<string, PendingSpawn>();
  private readonly foregroundWaiters = new Map<string, (answer: Foreground) => void>();
  private nextRequestId = 0;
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
      serviceName: 'Boafodesk pty host',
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

  /**
   * Asks which program runs in the foreground of a session. Resolves "not
   * busy" when the host is not running or does not answer in time.
   */
  foreground(id: string): Promise<Foreground> {
    const child = this.child;
    if (!child) return Promise.resolve(NOT_BUSY);
    const requestId = String((this.nextRequestId += 1));
    return new Promise<Foreground>((resolve) => {
      const timer = setTimeout(() => finish(NOT_BUSY), FOREGROUND_TIMEOUT_MS);
      const finish = (answer: Foreground): void => {
        clearTimeout(timer);
        this.foregroundWaiters.delete(requestId);
        resolve(answer);
      };
      this.foregroundWaiters.set(requestId, finish);
      child.postMessage({ type: 'foreground', id, requestId } satisfies HostRequest);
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
    if (message.type === 'foreground') {
      this.foregroundWaiters.get(message.requestId)?.({ busy: message.busy, name: message.name });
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
    for (const finish of [...this.foregroundWaiters.values()]) finish(NOT_BUSY);
  }
}
