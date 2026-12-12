import {
  UserFacingError,
  type EventChannel,
  type EventPayload,
  type MainMessagePort,
  type RemoteHostAccess,
  type VncCloseReason,
  type VncPrompt,
  type VncPromptAnswer,
  type VncSessionOptions,
} from '@boafodesk/contracts';
import {
  bridgeEventSchema,
  type BridgeEvent,
  type BridgeRequest,
  type BridgeRoute,
} from '../shared/host-protocol';
import type { VncEndpoint } from './saved-password';

/** Most sessions one window may have open. */
export const MAX_SESSIONS_PER_WINDOW = 8;
/** How long a session whose window closed waits for another window to attach. */
export const DETACHED_GRACE_MS = 10_000;

const INITIAL_OPTIONS: VncSessionOptions = { viewOnly: true, clipboardToServer: false };

/** A MessageChannelMain from Electron, as far as main uses it. */
export interface PortPair {
  readonly port1: MainMessagePort;
  readonly port2: MainMessagePort;
}

export interface SessionDeps {
  remoteHost(): RemoteHostAccess;
  send<C extends EventChannel>(windowId: number, channel: C, payload: EventPayload<C>): void;
  /** Sends the tab's end of a session's channel. False (port closed) when the window is gone. */
  sendPort(windowId: number, sessionId: string, port: MainMessagePort): boolean;
  createChannel(): PortPair;
  newId(): string;
  /** The profile's saved password if it was saved for `target`, else null. */
  savedPassword(profileId: string, target: string): Promise<string | null>;
  /** Saves a password the server accepted, bound to `target`. */
  savePassword(profileId: string, target: string, password: string): Promise<void>;
  detachGraceMs?: number;
}

export interface OpenSession {
  readonly windowId: number;
  readonly endpoint: VncEndpoint;
  /** The SSH connection the session runs through, for the SSH route. */
  readonly tunnelId: string | null;
  readonly profileId: string | null;
  /** targetBinding of the endpoint, or null when it has none (no profile, or SSH profile gone). */
  readonly target: string | null;
}

interface PendingPrompt {
  readonly promptId: string;
  readonly requestId: string;
  readonly prompt: VncPrompt;
}

interface SessionRecord extends Omit<OpenSession, 'windowId'> {
  readonly id: string;
  /** Null while the window that showed it is closed and no other window has attached. */
  windowId: number | null;
  state: 'connecting' | 'authenticating' | 'ready';
  /** True once the bridge reported ready, so attaching hands over a port. */
  signedIn: boolean;
  options: VncSessionOptions;
  prompt: PendingPrompt | null;
  /** A password the user asked to save, kept until the bridge says it worked. */
  toSave: { requestId: string; password: string } | null;
  /** The last password posted to the bridge: its request and whether the user typed it. */
  sent: { requestId: string; typed: boolean } | null;
}

export interface AttachResult {
  state: SessionRecord['state'];
  options: VncSessionOptions;
  pendingPrompt: { promptId: string; prompt: VncPrompt } | null;
}

/** "host:port", with brackets around an IPv6 address. */
export function serverLabel(endpoint: Pick<VncEndpoint, 'host' | 'port'>): string {
  const host = endpoint.host.includes(':') ? `[${endpoint.host}]` : endpoint.host;
  return `${host}:${endpoint.port}`;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Main's side of VNC sessions, without Electron: which window each session
 * belongs to, its password prompts and ports, and the messages to the bridge
 * in remote-host. Passwords pass through only on their way to the bridge or
 * the vault and are never put in an event or an error.
 */
export class VncSessions {
  private readonly sessions = new Map<string, SessionRecord>();
  /**
   * Profiles whose last password, saved or typed, the server refused. The
   * bridge ends a session on a refused password, so the next session of the
   * profile asks the user (retry) instead of sending the saved one again.
   */
  private readonly refused = new Set<string>();
  private subscribed = false;

  constructor(private readonly deps: SessionDeps) {}

  private host(): RemoteHostAccess {
    const host = this.deps.remoteHost();
    if (!this.subscribed) {
      this.subscribed = true;
      host.onVncEvent((event) => this.onBridgeEvent(event));
      host.onCrash(() => this.onCrash());
      host.onSshConnectionClosed((id) => this.onSshClosed(id));
    }
    return host;
  }

  private post(request: BridgeRequest, ports?: readonly MainMessagePort[]): void {
    this.host().postVnc(request, ports);
  }

  count(windowId: number): number {
    let count = 0;
    for (const record of this.sessions.values()) if (record.windowId === windowId) count += 1;
    return count;
  }

  has(sessionId: string): boolean {
    return this.sessions.has(sessionId);
  }

  /** Registers a session for the window and asks the bridge to open it. Returns its id. */
  open(session: OpenSession): string {
    if (this.count(session.windowId) >= MAX_SESSIONS_PER_WINDOW) {
      throw new UserFacingError(
        `This window already has ${MAX_SESSIONS_PER_WINDOW} VNC sessions open. Close one first.`,
      );
    }
    const { host, port, route } = session.endpoint;
    if ((route.kind === 'ssh') !== (session.tunnelId !== null)) {
      throw new Error('Only a session through SSH takes an SSH connection, and it needs one');
    }
    const bridgeRoute: BridgeRoute =
      session.tunnelId !== null
        ? { kind: 'ssh', connectionId: session.tunnelId }
        : { kind: 'direct' };
    const id = this.deps.newId();
    this.sessions.set(id, {
      ...session,
      id,
      state: 'connecting',
      signedIn: false,
      options: { ...INITIAL_OPTIONS },
      prompt: null,
      toSave: null,
      sent: null,
    });
    this.post({ op: 'open', sessionId: id, host, port, route: bridgeRoute });
    return id;
  }

  private requireOwned(sessionId: string, windowId: number): SessionRecord {
    const record = this.sessions.get(sessionId);
    if (!record) throw new Error('Unknown VNC session');
    if (record.windowId !== windowId) throw new Error('The VNC session belongs to another window');
    return record;
  }

  /** Throws unless the session exists and `windowId` owns it. */
  requireOwner(sessionId: string, windowId: number): void {
    this.requireOwned(sessionId, windowId);
  }

  /** True when `windowId` owns the session and its options let text go to the server. */
  clipboardToServer(sessionId: string, windowId: number): boolean {
    const record = this.sessions.get(sessionId);
    return (
      record !== undefined &&
      record.windowId === windowId &&
      record.options.clipboardToServer &&
      !record.options.viewOnly
    );
  }

  answer(sessionId: string, promptId: string, answer: VncPromptAnswer, windowId: number): void {
    const record = this.requireOwned(sessionId, windowId);
    const pending = record.prompt;
    if (!pending || pending.promptId !== promptId) throw new Error('This prompt is no longer open');
    record.prompt = null;
    const requestId = pending.requestId;
    if (answer.kind === 'cancel') {
      this.post({ op: 'password', sessionId, requestId, password: null });
      return;
    }
    if (answer.save && pending.prompt.canSave) {
      record.toSave = { requestId, password: answer.value };
    }
    record.sent = { requestId, typed: true };
    this.post({ op: 'password', sessionId, requestId, password: answer.value });
  }

  /** Moves a session to `windowId`, for a tab that moved. Null if the session is gone. */
  attach(sessionId: string, windowId: number): AttachResult | null {
    const record = this.sessions.get(sessionId);
    if (!record) return null;
    if (record.tunnelId !== null && !this.host().adoptSshConnection(record.tunnelId, windowId)) {
      this.close(record);
      return null;
    }
    record.windowId = windowId;
    if (record.signedIn) this.handOver(record);
    if (!this.sessions.has(sessionId)) return null;
    const prompt = record.prompt;
    if (prompt) {
      this.deps.send(windowId, 'vnc:prompt', {
        sessionId,
        promptId: prompt.promptId,
        prompt: prompt.prompt,
      });
    }
    return {
      state: record.state,
      options: { ...record.options },
      pendingPrompt: prompt ? { promptId: prompt.promptId, prompt: prompt.prompt } : null,
    };
  }

  setOptions(sessionId: string, options: VncSessionOptions, windowId: number): void {
    const record = this.requireOwned(sessionId, windowId);
    record.options = { ...options };
    this.post({ op: 'options', sessionId, options: { ...options } });
  }

  /** Ends a session the window owns. A session that already ended is ignored. */
  disconnect(sessionId: string, windowId: number): void {
    if (!this.sessions.has(sessionId)) return;
    this.close(this.requireOwned(sessionId, windowId));
  }

  /** Forgets that the server refused a profile's password, after the saved one changed. */
  forgetRefused(profileId: string): void {
    this.refused.delete(profileId);
  }

  /** Detaches every session shown in a closed window and ends those not picked up in time. */
  windowClosed(windowId: number): void {
    const detached: SessionRecord[] = [];
    for (const record of this.sessions.values()) {
      if (record.windowId === windowId) {
        record.windowId = null;
        detached.push(record);
      }
    }
    if (detached.length === 0) return;
    setTimeout(() => {
      for (const record of detached) {
        if (this.sessions.get(record.id) === record && record.windowId === null) this.close(record);
      }
    }, this.deps.detachGraceMs ?? DETACHED_GRACE_MS).unref();
  }

  /** Sends a new channel to the session's window and the other end to the bridge. */
  private handOver(record: SessionRecord): void {
    const windowId = record.windowId;
    if (windowId === null) return;
    const { port1, port2 } = this.deps.createChannel();
    if (!this.deps.sendPort(windowId, record.id, port2)) {
      port1.close();
      record.windowId = null;
      this.close(record);
      return;
    }
    this.post({ op: 'attach', sessionId: record.id }, [port1]);
  }

  /** Asks the bridge to end a session, then forgets it and its SSH connection. */
  private close(record: SessionRecord): void {
    this.post({ op: 'close', sessionId: record.id });
    this.end(record, 'closed');
  }

  private end(
    record: SessionRecord,
    reason: VncCloseReason,
    message?: string,
    closeTunnel = true,
  ): void {
    if (this.sessions.get(record.id) !== record) return;
    this.sessions.delete(record.id);
    record.prompt = null;
    record.toSave = null;
    if (record.windowId !== null) {
      this.deps.send(record.windowId, 'vnc:status', {
        sessionId: record.id,
        state: reason === 'closed' ? 'closed' : 'error',
        reason,
        ...(message !== undefined ? { message } : {}),
      });
    }
    if (closeTunnel && record.tunnelId !== null) {
      this.host().closeSshConnection(record.tunnelId);
    }
  }

  onBridgeEvent(raw: unknown): void {
    const parsed = bridgeEventSchema.safeParse(raw);
    if (!parsed.success) {
      console.error('Ignoring an invalid event from the VNC bridge');
      return;
    }
    const event = parsed.data;
    const record = this.sessions.get(event.sessionId);
    if (!record) return;
    switch (event.type) {
      case 'status':
        this.onStatus(record, event);
        break;
      case 'ask':
        this.onAsk(record, event.requestId, event.retry).catch((error: unknown) => {
          console.error('Could not handle a VNC password request:', describe(error));
        });
        break;
      case 'passwordOk':
        this.onPasswordOk(record, event.requestId);
        break;
      case 'closed':
        if (event.reason === 'auth-failed' && record.profileId !== null && record.sent !== null) {
          this.refused.add(record.profileId);
        }
        this.end(record, event.reason, event.message);
        break;
    }
  }

  private onStatus(record: SessionRecord, event: Extract<BridgeEvent, { type: 'status' }>): void {
    record.state = event.state;
    if (record.windowId !== null) {
      this.deps.send(record.windowId, 'vnc:status', {
        sessionId: record.id,
        state: event.state,
        ...(event.desktopName !== undefined ? { desktopName: event.desktopName } : {}),
      });
    }
    if (event.state === 'ready' && !record.signedIn) {
      record.signedIn = true;
      this.handOver(record);
    }
  }

  private async onAsk(record: SessionRecord, requestId: string, retry: boolean): Promise<void> {
    record.prompt = null;
    record.toSave = null;
    record.sent = null;
    const { profileId, target } = record;
    if (profileId !== null && this.refused.has(profileId)) retry = true;
    if (!retry && profileId !== null && target !== null) {
      let saved: string | null = null;
      try {
        saved = await this.deps.savedPassword(profileId, target);
      } catch (error) {
        console.error('Could not read the saved VNC password:', describe(error));
      }
      if (this.sessions.get(record.id) !== record) return;
      if (saved !== null) {
        record.sent = { requestId, typed: false };
        this.post({ op: 'password', sessionId: record.id, requestId, password: saved });
        return;
      }
    }
    const prompt: VncPrompt = {
      kind: 'password',
      server: serverLabel(record.endpoint),
      retry,
      canSave: profileId !== null && target !== null,
    };
    const promptId = this.deps.newId();
    record.prompt = { promptId, requestId, prompt };
    if (record.windowId !== null) {
      this.deps.send(record.windowId, 'vnc:prompt', { sessionId: record.id, promptId, prompt });
    }
  }

  private onPasswordOk(record: SessionRecord, requestId: string): void {
    const sent = record.sent;
    if (sent?.requestId === requestId && sent.typed && record.profileId !== null) {
      this.refused.delete(record.profileId);
    }
    const pending = record.toSave;
    if (!pending || pending.requestId !== requestId) return;
    record.toSave = null;
    const { profileId, target } = record;
    if (profileId === null || target === null) return;
    this.deps.savePassword(profileId, target, pending.password).catch((error: unknown) => {
      console.error('Could not save the VNC password:', describe(error));
    });
  }

  /** remote-host ended: every session in it is gone. */
  private onCrash(): void {
    for (const record of [...this.sessions.values()]) this.end(record, 'lost');
  }

  /** An SSH connection ended: the sessions through it are gone. */
  private onSshClosed(connectionId: string): void {
    for (const record of [...this.sessions.values()]) {
      if (record.tunnelId !== connectionId) continue;
      this.post({ op: 'close', sessionId: record.id });
      this.end(record, 'lost', undefined, false);
    }
  }
}
