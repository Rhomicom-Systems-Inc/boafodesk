import { utilityProcess, type MessagePortMain, type UtilityProcess } from 'electron';
import type { MainMessagePort } from '@boafodesk/contracts';
import { hostEventSchema, type HostEvent, type HostRequest } from '../host/protocol';

/** At most this many unexpected restarts within RESTART_WINDOW_MS. */
const MAX_RESTARTS = 3;
const RESTART_WINDOW_MS = 60_000;
/** Covers the host's own wait for the transfer engine (2 s) and its exit delay. */
const STOP_GRACE_MS = 3_000;

/**
 * Starts the remote-host utility process, sends it requests and passes its
 * events on. Restarts it after a crash, a bounded number of times.
 */
export class RemoteHostClient {
  private child: UtilityProcess | null = null;
  private restarts: number[] = [];
  private stopping = false;

  constructor(
    private readonly modulePath: string,
    private readonly onEvent: (event: HostEvent) => void,
    /** Called when the process ended without being asked to. Its connections are gone. */
    private readonly onCrash: () => void,
  ) {}

  start(): void {
    if (this.child || this.stopping) return;
    const child = utilityProcess.fork(this.modulePath, [], {
      serviceName: 'Boafodesk remote host',
      stdio: 'inherit',
    });
    this.child = child;
    child.on('message', (message: unknown) => this.receive(message));
    child.on('exit', () => {
      if (this.child !== child) return;
      this.child = null;
      if (this.stopping) return;
      this.onCrash();
      const now = Date.now();
      this.restarts = this.restarts.filter((t) => now - t < RESTART_WINDOW_MS);
      if (this.restarts.length >= MAX_RESTARTS) {
        console.error('remote host keeps crashing; not restarting it');
        return;
      }
      this.restarts.push(now);
      this.start();
    });
  }

  /** Sends a request, with MessagePorts for the extension it names. */
  post(request: HostRequest, ports: readonly MainMessagePort[] = []): void {
    if (!this.child) this.start();
    if (!this.child) throw new Error('The SSH process is not running');
    // MainMessagePort is the contracts package's opaque name for MessagePortMain.
    this.child.postMessage(request, ports as MessagePortMain[]);
  }

  /** Closes every connection, then the process itself. Does not restart it. */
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
    const parsed = hostEventSchema.safeParse(message);
    if (!parsed.success) {
      console.error('remote host sent a malformed message');
      return;
    }
    this.onEvent(parsed.data);
  }
}
