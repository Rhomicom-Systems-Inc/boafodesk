import type { NetToolEvent } from '@boafodesk/contracts';
import { toolHostEventSchema, type HostToolJob } from '../host/protocol';
import type { ClientTimers, ForkHost, HostProcess } from './scan-host-client';
import { IDLE_STOP_MS, MAX_CRASHES } from './scan-host-client';

const CRASH_WINDOW_MS = 60_000;
const STOP_GRACE_MS = 1_000;

/** Events of one run. "finished" is always the last. */
export type ToolEventListener = (event: NetToolEvent) => void;

/** What the network tools in main need from their scan-host instance. */
export interface ToolHostLink {
  /** Starts a run. Throws when scan-host cannot be started. */
  start(runId: string, job: HostToolJob, listener: ToolEventListener): void;
  cancel(runId: string): void;
  stop(): Promise<void>;
}

/**
 * Runs the network tools in a scan-host instance of their own, so a crash
 * never ends a scan and a scan never holds up a tool. The process starts
 * with the first run and stops IDLE_STOP_MS after the last one ends. A crash
 * ends every run in flight with an error.
 */
export class ToolHostClient implements ToolHostLink {
  private child: HostProcess | null = null;
  private readonly runs = new Map<string, ToolEventListener>();
  private crashes: number[] = [];
  private idleTimer: unknown = null;
  private stopping = false;
  private readonly leaving = new Map<HostProcess, () => void>();

  constructor(
    private readonly fork: ForkHost,
    private readonly timers: ClientTimers,
    private readonly now: () => number = Date.now,
  ) {}

  start(runId: string, job: HostToolJob, listener: ToolEventListener): void {
    if (this.runs.has(runId)) throw new Error('The run id is in use');
    const child = this.ensureChild();
    this.clearIdle();
    this.runs.set(runId, listener);
    child.postMessage({ type: 'tool:start', runId, job });
  }

  cancel(runId: string): void {
    if (this.runs.has(runId)) this.child?.postMessage({ type: 'tool:cancel', runId });
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.clearIdle();
    this.endRuns('The tool was stopped because the app is closing.');
    await this.shutdownChild();
  }

  private ensureChild(): HostProcess {
    if (this.child) return this.child;
    if (this.stopping) throw new Error('The network tools are shutting down');
    const now = this.now();
    this.crashes = this.crashes.filter((at) => now - at < CRASH_WINDOW_MS);
    if (this.crashes.length >= MAX_CRASHES) {
      throw new Error('The network tools process keeps stopping. Try again in a minute.');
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
      console.error(`netscan: tool host exited with code ${code}`);
      this.endRuns('The network tools process stopped unexpectedly.');
    });
    return child;
  }

  private receive(child: HostProcess, message: unknown): void {
    if (child !== this.child) return;
    const parsed = toolHostEventSchema.safeParse(message);
    if (!parsed.success) {
      console.error('netscan: tool host sent a malformed message');
      return;
    }
    const { runId, event } = parsed.data;
    const listener = this.runs.get(runId);
    if (!listener) return;
    if (event.type === 'finished') {
      this.runs.delete(runId);
      if (this.runs.size === 0) this.scheduleIdle();
    }
    listener(event);
  }

  private endRuns(message: string): void {
    const listeners = [...this.runs.values()];
    this.runs.clear();
    for (const listener of listeners) listener({ type: 'finished', outcome: 'error', message });
  }

  private scheduleIdle(): void {
    this.clearIdle();
    this.idleTimer = this.timers.set(() => {
      this.idleTimer = null;
      if (this.runs.size === 0) void this.shutdownChild();
    }, IDLE_STOP_MS);
  }

  private clearIdle(): void {
    if (this.idleTimer !== null) this.timers.clear(this.idleTimer);
    this.idleTimer = null;
  }

  private shutdownChild(): Promise<void> {
    const child = this.child;
    if (!child) return Promise.resolve();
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
