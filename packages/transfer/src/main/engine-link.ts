import type { RemoteHostAccess } from '@kentedesk/contracts';
import {
  engineEventSchema,
  engineRequestSchema,
  type EngineEvent,
  type EngineRequest,
  type FsCall,
} from '../engine/protocol';

/** How long a file operation may take before main gives up waiting for its result. */
export const CALL_TIMEOUT_MS = 60_000;

export interface EngineLimits {
  readonly maxConnectionsPerServer: number;
  readonly retries: number;
}

/** Engine events other than call results. */
export type EngineNotice = Exclude<EngineEvent, { type: 'result' }>;

export interface EngineLinkDeps {
  /** The remote-host process. Looked up on first use, because services are not ready during register(). */
  remoteHost(): RemoteHostAccess;
  limits(): EngineLimits;
  /** Calls `listener` whenever a transfer setting changes. */
  onLimitsChange(listener: () => void): void;
  newId(): string;
  callTimeoutMs?: number;
}

export interface EngineListeners {
  notice(event: EngineNotice): void;
  /** The remote-host process ended unexpectedly. Pending calls are already rejected. */
  crashed(): void;
  sshClosed(connectionId: string): void;
}

interface PendingCall {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Main's connection to the transfer engine. Every message is checked against
 * the protocol schemas in both directions. The engine gets its limits before
 * the first other message, and again after a crash restarted it.
 */
export class EngineLink {
  private subscribed = false;
  private configured = false;
  private readonly calls = new Map<string, PendingCall>();

  constructor(
    private readonly deps: EngineLinkDeps,
    private readonly listeners: EngineListeners,
  ) {}

  private host(): RemoteHostAccess {
    const host = this.deps.remoteHost();
    if (!this.subscribed) {
      this.subscribed = true;
      host.onTransferEvent((event) => this.onEvent(event));
      host.onCrash(() => this.onCrash());
      host.onSshConnectionClosed((id) => this.listeners.sshClosed(id));
      this.deps.onLimitsChange(() => {
        if (this.configured) this.send(host, this.configureMessage());
      });
    }
    if (!this.configured) {
      this.configured = true;
      this.send(host, this.configureMessage());
      // Main's copy of the queue starts from what the engine holds.
      this.send(host, { type: 'queueSnapshot' });
    }
    return host;
  }

  private configureMessage(): EngineRequest {
    const limits = this.deps.limits();
    return {
      type: 'configure',
      maxConnectionsPerServer: limits.maxConnectionsPerServer,
      retries: limits.retries,
    };
  }

  private send(host: RemoteHostAccess, request: EngineRequest): void {
    host.postTransfer(engineRequestSchema.parse(request));
  }

  /** Makes sure the engine is configured and listened to, e.g. to receive queue events. */
  start(): void {
    this.host();
  }

  post(request: EngineRequest): void {
    this.send(this.host(), request);
  }

  /** "user@host:port" of a live SSH connection, or null. */
  sshLabel(connectionId: string): string | null {
    return this.deps.remoteHost().sshConnectionLabel(connectionId);
  }

  /**
   * True when `closedId` ended and the live `liveId` reaches the same SSH
   * target and host key, and `windowId` owned both.
   */
  sameSshTarget(closedId: string, liveId: string, windowId: number): boolean {
    return this.deps.remoteHost().sameSshTarget(closedId, liveId, windowId);
  }

  /** Runs a file operation in the engine and resolves with its value. Errors carry the engine's message. */
  call(connectionId: string, call: FsCall, timeoutMs?: number): Promise<unknown> {
    const host = this.host();
    const requestId = this.deps.newId();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => {
          this.calls.delete(requestId);
          reject(new Error('The server did not answer in time'));
        },
        timeoutMs ?? this.deps.callTimeoutMs ?? CALL_TIMEOUT_MS,
      );
      this.calls.set(requestId, { resolve, reject, timer });
      try {
        this.send(host, { type: 'call', requestId, connectionId, call });
      } catch (error) {
        clearTimeout(timer);
        this.calls.delete(requestId);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private onEvent(raw: unknown): void {
    const parsed = engineEventSchema.safeParse(raw);
    if (!parsed.success) {
      console.error('Ignoring a transfer engine event that does not match the protocol');
      return;
    }
    const event = parsed.data;
    if (event.type !== 'result') {
      this.listeners.notice(event);
      return;
    }
    const pending = this.calls.get(event.requestId);
    if (!pending) return;
    this.calls.delete(event.requestId);
    clearTimeout(pending.timer);
    if (event.ok) pending.resolve(event.value);
    else pending.reject(new Error(event.error));
  }

  private onCrash(): void {
    this.configured = false;
    const pending = [...this.calls.values()];
    this.calls.clear();
    for (const call of pending) {
      clearTimeout(call.timer);
      call.reject(new Error('The transfer process stopped unexpectedly'));
    }
    this.listeners.crashed();
  }
}
