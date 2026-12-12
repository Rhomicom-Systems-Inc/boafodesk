import type { ApiError, ApiResponseSummary } from '@boafodesk/contracts';
import {
  apiHostEventSchema,
  type ApiHostRequest,
  type ResolvedRequest,
  type SpoolTarget,
} from '../shared/api-host-protocol';

/** The part of Electron's UtilityProcess the clients use. Faked in tests. */
export interface HostProcess<Request> {
  postMessage(message: Request): void;
  onMessage(listener: (message: unknown) => void): void;
  onExit(listener: (code: number) => void): void;
  kill(): void;
}

export interface ClientTimers {
  set(callback: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

export type RequestOutcome =
  { ok: true; response: ApiResponseSummary } | { ok: false; error: ApiError };

export type FetchOutcome =
  | { ok: true; text: string; finalUrl: string; contentType: string | null }
  | { ok: false; error: ApiError };

/** What the main module needs from api-host. */
export interface ApiHostLink {
  /** Sends a resolved request. Resolves when it finished, failed or was cancelled. */
  request(
    requestId: string,
    request: ResolvedRequest,
    spool: SpoolTarget,
    onProgress: (receivedBytes: number, contentLength: number | null) => void,
  ): Promise<RequestOutcome>;
  cancelRequest(requestId: string): void;
  /** Fetches a spec or a $ref document as text. */
  fetch(
    fetchId: string,
    url: string,
    allowedOrigins: readonly string[],
    maxBytes: number,
  ): Promise<FetchOutcome>;
  cancelFetch(fetchId: string): void;
  stop(): Promise<void>;
}

/** api-host stops after this long with nothing running. */
export const IDLE_STOP_MS = 60_000;
/** At most this many crashes within CRASH_WINDOW_MS before starting again is refused. */
export const MAX_CRASHES = 3;
const CRASH_WINDOW_MS = 60_000;
const STOP_GRACE_MS = 1_000;

const stoppedError = (message: string): ApiError => ({ code: 'network', message });

type Pending =
  | {
      kind: 'request';
      resolve: (outcome: RequestOutcome) => void;
      onProgress: (receivedBytes: number, contentLength: number | null) => void;
    }
  | { kind: 'fetch'; resolve: (outcome: FetchOutcome) => void };

/**
 * Starts api-host when a request or fetch starts and stops it after
 * IDLE_STOP_MS with nothing running. A crash fails everything running with a
 * network error; the next call starts a new process, unless it crashed
 * MAX_CRASHES times lately.
 */
export class ApiHostClient implements ApiHostLink {
  private child: HostProcess<ApiHostRequest> | null = null;
  private readonly pending = new Map<string, Pending>();
  private crashes: number[] = [];
  private idleTimer: unknown = null;
  private stopping = false;
  private stale = false;
  private readonly leaving = new Map<HostProcess<ApiHostRequest>, () => void>();

  constructor(
    private readonly fork: () => HostProcess<ApiHostRequest>,
    private readonly timers: ClientTimers,
    private readonly now: () => number = Date.now,
  ) {}

  request(
    requestId: string,
    request: ResolvedRequest,
    spool: SpoolTarget,
    onProgress: (receivedBytes: number, contentLength: number | null) => void,
  ): Promise<RequestOutcome> {
    const key = `r:${requestId}`;
    if (this.pending.has(key)) throw new Error('A request with this id is running');
    return new Promise((resolve) => {
      const child = this.start(resolve);
      if (!child) return;
      this.pending.set(key, { kind: 'request', resolve, onProgress });
      child.postMessage({ type: 'request:start', requestId, request, spool });
    });
  }

  cancelRequest(requestId: string): void {
    if (this.pending.has(`r:${requestId}`)) {
      this.child?.postMessage({ type: 'request:cancel', requestId });
    }
  }

  fetch(
    fetchId: string,
    url: string,
    allowedOrigins: readonly string[],
    maxBytes: number,
  ): Promise<FetchOutcome> {
    const key = `f:${fetchId}`;
    if (this.pending.has(key)) throw new Error('A fetch with this id is running');
    return new Promise((resolve) => {
      const child = this.start(resolve);
      if (!child) return;
      this.pending.set(key, { kind: 'fetch', resolve });
      child.postMessage({
        type: 'fetch:start',
        fetchId,
        url,
        allowedOrigins: [...allowedOrigins],
        maxBytes,
      });
    });
  }

  cancelFetch(fetchId: string): void {
    if (this.pending.has(`f:${fetchId}`))
      this.child?.postMessage({ type: 'fetch:cancel', fetchId });
  }

  /**
   * The next request or fetch runs in a newly forked process, once nothing
   * runs in the current one. Used after the fork's session changes.
   */
  renew(): void {
    if (!this.child) return;
    this.stale = true;
    if (this.pending.size === 0) void this.shutdownChild();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.clearIdle();
    this.failAll('The app is closing.');
    await this.shutdownChild();
  }

  /** The running child, or null after failing `resolve` when none can start. */
  private start(
    resolve: (outcome: { ok: false; error: ApiError }) => void,
  ): HostProcess<ApiHostRequest> | null {
    try {
      const child = this.ensureChild();
      this.clearIdle();
      return child;
    } catch (error) {
      resolve({
        ok: false,
        error: stoppedError(error instanceof Error ? error.message : String(error)),
      });
      return null;
    }
  }

  private ensureChild(): HostProcess<ApiHostRequest> {
    if (this.child && this.stale && this.pending.size === 0) void this.shutdownChild();
    if (this.child) return this.child;
    if (this.stopping) throw new Error('The app is closing.');
    const now = this.now();
    this.crashes = this.crashes.filter((at) => now - at < CRASH_WINDOW_MS);
    if (this.crashes.length >= MAX_CRASHES) {
      throw new Error('The request process keeps stopping. Try again in a minute.');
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
      console.error(`apiclient: api-host exited with code ${code}`);
      this.failAll('The request process stopped unexpectedly.');
    });
    return child;
  }

  private receive(child: HostProcess<ApiHostRequest>, message: unknown): void {
    if (child !== this.child) return;
    const parsed = apiHostEventSchema.safeParse(message);
    if (!parsed.success) {
      console.error('apiclient: api-host sent a malformed message');
      return;
    }
    const event = parsed.data;
    if (event.type === 'request:progress') {
      const pending = this.pending.get(`r:${event.requestId}`);
      if (pending?.kind === 'request') pending.onProgress(event.receivedBytes, event.contentLength);
      return;
    }
    if (event.type === 'request:done' || event.type === 'request:failed') {
      const key = `r:${event.requestId}`;
      const pending = this.pending.get(key);
      if (pending?.kind !== 'request') return;
      this.pending.delete(key);
      pending.resolve(
        event.type === 'request:done'
          ? { ok: true, response: event.response }
          : { ok: false, error: event.error },
      );
    } else {
      const key = `f:${event.fetchId}`;
      const pending = this.pending.get(key);
      if (pending?.kind !== 'fetch') return;
      this.pending.delete(key);
      pending.resolve(
        event.type === 'fetch:done'
          ? {
              ok: true,
              text: event.text,
              finalUrl: event.finalUrl,
              contentType: event.contentType,
            }
          : { ok: false, error: event.error },
      );
    }
    if (this.pending.size === 0) this.scheduleIdle();
  }

  private failAll(message: string): void {
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const entry of pending) entry.resolve({ ok: false, error: stoppedError(message) });
  }

  private scheduleIdle(): void {
    this.clearIdle();
    this.idleTimer = this.timers.set(() => {
      this.idleTimer = null;
      if (this.pending.size === 0) void this.shutdownChild();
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
    this.stale = false;
    // Detached at once, so a request that starts meanwhile gets a new process.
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
