import { randomUUID } from 'node:crypto';
import { connect as netConnect } from 'node:net';
import type {
  CreateRemoteHostExtension,
  RemoteHostExtensionContext,
  RemoteHostPort,
  TunnelStream,
  VncCloseReason,
  VncSessionOptions,
} from '@boafodesk/contracts';
import {
  bridgeRequestSchema,
  portAckSchema,
  PORT_MAX_CHUNK,
  PORT_WINDOW,
  type BridgeEvent,
  type BridgeRequest,
  type BridgeRoute,
} from '../shared/host-protocol';
import { vncPasswordKey } from './des';
import { ClientFilter, FilterError } from './filter';
import { HandshakeError, ServerLink, signIn, type ServerInit } from './handshake';

/** Time a sign-in may take, not counting the wait for the user's password. */
export const HANDSHAKE_TIMEOUT_MS = 10_000;
/** Most sessions one remote-host process runs. */
export const MAX_SESSIONS = 32;
/** Ended session ids remembered so each gets exactly one closed event. */
const REMEMBERED_ENDED = 1024;
/**
 * Waits before each new try when a one-viewer server still refuses after the
 * old stream was dropped: it may not have seen that stream close yet.
 */
const REFUSED_RETRY_MS = [100, 250, 500, 1000];

/** The server banner, security list (one type: None) and SecurityResult OK noVNC gets. */
const SERVER_BANNER = Buffer.from('RFB 003.008\n', 'latin1');
const SECURITY_LIST_NONE = Buffer.from([1, 1]);
const SECURITY_OK = Buffer.alloc(4);

/** A MessagePort handed to the session, and where it stands in the handshake with noVNC. */
interface PortState {
  readonly port: RemoteHostPort;
  phase: 'waiting' | 'version' | 'security' | 'clientinit' | 'proxy';
  link: ServerLink | null;
  /** Bytes from noVNC during its handshake. */
  inbox: Buffer;
  filter: ClientFilter | null;
  /** Bytes posted to the tab and not acknowledged yet. */
  unacked: number;
  paused: boolean;
  /** True once a newer port replaced this one or the session ended. */
  retired: boolean;
}

interface Session {
  readonly id: string;
  readonly host: string;
  readonly port: number;
  readonly route: BridgeRoute;
  state: 'opening' | 'ready' | 'ended';
  options: VncSessionOptions;
  /** The DES key from the password the server accepted, kept for a new stream after a window move. */
  key: Buffer | null;
  /** The signed-in stream noVNC is (or will be) served from. */
  link: ServerLink | null;
  init: ServerInit | null;
  /** Links still signing in. */
  readonly signingIn: Set<ServerLink>;
  /** The port being served. */
  served: PortState | null;
  /** The newest port, waiting for the session to be ready or for a new stream. */
  waiting: PortState | null;
  readonly ports: Set<PortState>;
  everServed: boolean;
  reattaching: boolean;
  ask: { requestId: string; resolve: (key: Buffer | null) => void } | null;
}

function describe(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 1000);
}

function isClientBytes(data: unknown): data is ArrayBuffer | Uint8Array {
  return data instanceof ArrayBuffer || data instanceof Uint8Array;
}

/** Stops a timer while the user types a password, and starts it again after. */
class HandshakeTimer {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private deadline = 0;
  private remaining: number;
  private fire: () => void = () => undefined;
  readonly expired: Promise<never>;

  constructor(ms: number, onExpire: () => HandshakeError) {
    this.remaining = ms;
    this.expired = new Promise<never>((_resolve, reject) => {
      this.fire = () => reject(onExpire());
    });
    this.resume();
  }

  pause(): void {
    if (this.timer === null) return;
    clearTimeout(this.timer);
    this.timer = null;
    this.remaining = Math.max(0, this.deadline - Date.now());
  }

  resume(): void {
    if (this.timer !== null) return;
    this.deadline = Date.now() + this.remaining;
    this.timer = setTimeout(() => this.fire(), this.remaining);
  }

  clear(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.fire = () => undefined;
  }
}

/**
 * The VNC bridge in the remote-host process. It signs in to the VNC server
 * itself (the password never reaches a renderer), then plays a server with
 * no sign-in to the tab's noVNC over a MessagePort, passes server bytes
 * through, and frames and filters every client message (view-only and the
 * clipboard setting are enforced here). Messages: ../shared/host-protocol.
 */
export const createVncBridge: CreateRemoteHostExtension = (context) => new VncBridge(context);

class VncBridge {
  private readonly sessions = new Map<string, Session>();
  /** Session ids that already got their closed event. */
  private readonly ended = new Set<string>();

  constructor(private readonly context: RemoteHostExtensionContext) {}

  handle(message: unknown, ports: readonly RemoteHostPort[]): void {
    const parsed = bridgeRequestSchema.safeParse(message);
    if (!parsed.success) {
      for (const port of ports) port.close();
      return;
    }
    const request = parsed.data;
    if (request.op !== 'attach') for (const port of ports) port.close();
    switch (request.op) {
      case 'open':
        this.open(request);
        break;
      case 'password':
        this.password(request);
        break;
      case 'attach':
        this.attach(request.sessionId, ports);
        break;
      case 'options':
        this.setOptions(request.sessionId, request.options);
        break;
      case 'close': {
        const session = this.sessions.get(request.sessionId);
        if (session) this.end(session, 'closed');
        break;
      }
    }
  }

  connectionClosed(connectionId: string): void {
    for (const session of [...this.sessions.values()]) {
      if (session.route.kind === 'ssh' && session.route.connectionId === connectionId) {
        this.end(session, 'lost', 'The SSH connection closed');
      }
    }
  }

  async shutdown(): Promise<void> {
    for (const session of [...this.sessions.values()]) this.end(session, 'closed');
  }

  private emit(event: BridgeEvent): void {
    this.context.emit(event);
  }

  /** Answers a request for a session that does not exist, once per id. */
  private unknown(sessionId: string): void {
    if (this.ended.has(sessionId)) return;
    this.remember(sessionId);
    this.emit({ type: 'closed', sessionId, reason: 'closed', message: 'No such VNC session' });
  }

  private remember(sessionId: string): void {
    this.ended.add(sessionId);
    if (this.ended.size > REMEMBERED_ENDED) {
      const oldest = this.ended.values().next().value;
      if (oldest !== undefined) this.ended.delete(oldest);
    }
  }

  private open(request: Extract<BridgeRequest, { op: 'open' }>): void {
    const { sessionId } = request;
    if (this.sessions.has(sessionId) || this.ended.has(sessionId)) return;
    if (this.sessions.size >= MAX_SESSIONS) {
      this.remember(sessionId);
      this.emit({ type: 'closed', sessionId, reason: 'closed', message: 'Too many VNC sessions' });
      return;
    }
    const session: Session = {
      id: sessionId,
      host: request.host,
      port: request.port,
      route: request.route,
      state: 'opening',
      options: { viewOnly: true, clipboardToServer: false },
      key: null,
      link: null,
      init: null,
      signingIn: new Set(),
      served: null,
      waiting: null,
      ports: new Set(),
      everServed: false,
      reattaching: false,
      ask: null,
    };
    this.sessions.set(sessionId, session);
    this.emit({ type: 'status', sessionId, state: 'connecting' });
    this.connect(session, true).then(
      ({ link, init }) => {
        if (session.state === 'ended') {
          link.destroy();
          return;
        }
        this.adopt(session, link, init);
        session.state = 'ready';
        this.emit({ type: 'status', sessionId, state: 'ready', desktopName: init.desktopName });
        const waiting = session.waiting;
        session.waiting = null;
        if (waiting) this.serve(session, waiting);
      },
      (error: unknown) => this.failed(session, error),
    );
  }

  private failed(session: Session, error: unknown): void {
    if (error instanceof HandshakeError) this.end(session, error.reason, error.message);
    else this.end(session, 'lost', describe(error));
  }

  private password(request: Extract<BridgeRequest, { op: 'password' }>): void {
    const session = this.sessions.get(request.sessionId);
    if (!session) {
      this.unknown(request.sessionId);
      return;
    }
    const ask = session.ask;
    if (ask === null || ask.requestId !== request.requestId) return;
    session.ask = null;
    if (request.password === null) {
      this.end(session, 'closed', 'The sign-in was cancelled');
      return;
    }
    ask.resolve(vncPasswordKey(request.password));
  }

  /** Opens a stream to the server and signs in. first: the session's first stream, which may ask. */
  private async connect(
    session: Session,
    first: boolean,
  ): Promise<{ link: ServerLink; init: ServerInit }> {
    const attempt: {
      link: ServerLink | null;
      connected: boolean;
      expired: boolean;
      /** A key the user gave in this sign-in, wiped unless it becomes the session's. */
      asked: Buffer | null;
      requestId: string | null;
    } = { link: null, connected: false, expired: false, asked: null, requestId: null };
    const timer = new HandshakeTimer(HANDSHAKE_TIMEOUT_MS, () => {
      attempt.expired = true;
      attempt.link?.destroy();
      if (!attempt.connected) {
        return new HandshakeError('unreachable', 'The server did not answer in time');
      }
      if (attempt.link?.bannerSeen) return new HandshakeError('lost', 'The sign-in took too long');
      return new HandshakeError('not-vnc', 'The server did not answer like a VNC server');
    });
    const run = async (): Promise<{ link: ServerLink; init: ServerInit }> => {
      let stream: TunnelStream;
      try {
        stream = await this.openStream(session);
      } catch (error) {
        throw new HandshakeError('unreachable', describe(error));
      }
      attempt.connected = true;
      const link = new ServerLink(stream);
      attempt.link = link;
      if (attempt.expired || session.state === 'ended') link.destroy();
      else session.signingIn.add(link);
      const init = await signIn(link, {
        authenticating: () => {
          if (first) this.emit({ type: 'status', sessionId: session.id, state: 'authenticating' });
        },
        passwordKey: async () => {
          if (!first) {
            if (session.key === null) {
              throw new HandshakeError('auth-failed', 'The server now asks for a password');
            }
            return session.key;
          }
          const requestId = randomUUID();
          attempt.requestId = requestId;
          timer.pause();
          attempt.asked = await new Promise<Buffer | null>((resolve) => {
            session.ask = { requestId, resolve };
            this.emit({ type: 'ask', sessionId: session.id, requestId, retry: false });
          });
          timer.resume();
          return attempt.asked;
        },
        passwordAccepted: () => {
          if (!first || attempt.asked === null || attempt.requestId === null) return;
          session.key = attempt.asked;
          attempt.asked = null;
          this.emit({ type: 'passwordOk', sessionId: session.id, requestId: attempt.requestId });
        },
      });
      return { link, init };
    };
    try {
      return await Promise.race([run(), timer.expired]);
    } catch (error) {
      attempt.link?.destroy();
      throw error;
    } finally {
      timer.clear();
      if (attempt.link !== null) session.signingIn.delete(attempt.link);
      attempt.asked?.fill(0);
    }
  }

  private openStream(session: Session): Promise<TunnelStream> {
    if (session.route.kind === 'ssh') {
      return this.context.openTunnel(session.route.connectionId, session.host, session.port);
    }
    const { host, port } = session;
    return new Promise((resolve, reject) => {
      const socket = netConnect({ host, port });
      socket.once('error', reject);
      socket.once('connect', () => {
        socket.removeListener('error', reject);
        resolve(socket);
      });
    });
  }

  /** Makes a signed-in link the session's current one. */
  private adopt(session: Session, link: ServerLink, init: ServerInit): void {
    session.link = link;
    session.init = init;
    link.stream.pause();
    link.onLost = () => {
      if (session.link === link) this.end(session, 'lost', 'The connection to the server was lost');
    };
  }

  private attach(sessionId: string, ports: readonly RemoteHostPort[]): void {
    if (ports.length !== 1) {
      for (const port of ports) port.close();
      return;
    }
    const port = ports[0]!;
    const session = this.sessions.get(sessionId);
    if (!session) {
      port.close();
      this.unknown(sessionId);
      return;
    }
    const state: PortState = {
      port,
      phase: 'waiting',
      link: null,
      inbox: Buffer.alloc(0),
      filter: null,
      unacked: 0,
      paused: false,
      retired: false,
    };
    session.ports.add(state);
    port.on('message', (event) => this.portMessage(session, state, event.data));
    port.on('close', () => this.portClosed(session, state));
    port.start();
    if (session.waiting) this.retire(session, session.waiting);
    if (session.state === 'opening' || session.reattaching) {
      session.waiting = state;
      return;
    }
    if (!session.everServed) {
      this.serve(session, state);
      return;
    }
    session.waiting = state;
    void this.reattach(session);
  }

  /** Opens and signs in a new stream for a new port, then drops the old stream and port. */
  private async reattach(session: Session): Promise<void> {
    session.reattaching = true;
    try {
      let result: { link: ServerLink; init: ServerInit };
      try {
        result = await this.connect(session, false);
      } catch (error) {
        if (session.state === 'ended') return;
        if (!(error instanceof HandshakeError) || !error.refusedViewer) throw error;
        // The server takes one viewer at a time: drop the old stream first, then try again.
        this.dropCurrent(session);
        const next = await this.connectAfterDrop(session);
        if (next === null) return;
        result = next;
      }
      if (session.state === 'ended') {
        result.link.destroy();
        return;
      }
      this.dropCurrent(session);
      this.adopt(session, result.link, result.init);
      session.reattaching = false;
      const waiting = session.waiting;
      session.waiting = null;
      if (waiting) this.serve(session, waiting);
    } catch (error) {
      this.failed(session, error);
    }
  }

  /**
   * Connects again after the old stream was dropped. A refusal is tried again
   * after REFUSED_RETRY_MS. Null if the session ended meanwhile.
   */
  private async connectAfterDrop(
    session: Session,
  ): Promise<{ link: ServerLink; init: ServerInit } | null> {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await this.connect(session, false);
      } catch (error) {
        const wait = REFUSED_RETRY_MS[attempt];
        if (wait === undefined || !(error instanceof HandshakeError) || !error.refusedViewer) {
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, wait));
        if (session.state === 'ended') return null;
      }
    }
  }

  /** Closes the current stream and the port it serves. */
  private dropCurrent(session: Session): void {
    if (session.served) this.retire(session, session.served);
    session.served = null;
    const link = session.link;
    session.link = null;
    session.init = null;
    link?.destroy();
  }

  private retire(session: Session, state: PortState): void {
    state.retired = true;
    session.ports.delete(state);
    if (session.waiting === state) session.waiting = null;
    state.port.close();
  }

  /** Starts the no-sign-in handshake with noVNC on a port, over the session's current stream. */
  private serve(session: Session, state: PortState): void {
    state.link = session.link;
    state.phase = 'version';
    session.served = state;
    session.everServed = true;
    this.post(session, state, SERVER_BANNER);
  }

  /**
   * A closed port does not end the session: only main does that. A tab that
   * moves to another window closes its port before the new window attaches,
   * so the stream it was served from is dropped, and the next attach signs in
   * a new one with the kept password.
   */
  private portClosed(session: Session, state: PortState): void {
    if (state.retired || session.state === 'ended') return;
    state.retired = true;
    session.ports.delete(state);
    if (session.waiting === state) session.waiting = null;
    if (session.served === state) this.dropCurrent(session);
  }

  private portMessage(session: Session, state: PortState, data: unknown): void {
    if (state.retired || session.state === 'ended') return;
    if (isClientBytes(data)) {
      const bytes =
        data instanceof ArrayBuffer
          ? Buffer.from(data)
          : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
      if (bytes.length > PORT_MAX_CHUNK) {
        this.end(session, 'closed', 'The viewer sent a chunk that is too large');
        return;
      }
      this.clientBytes(session, state, bytes);
      return;
    }
    const ack = portAckSchema.safeParse(data);
    if (!ack.success) {
      this.end(session, 'closed', 'The viewer sent an unexpected message');
      return;
    }
    if (ack.data.ack > state.unacked) {
      this.end(session, 'closed', 'The viewer acknowledged more than it received');
      return;
    }
    state.unacked -= ack.data.ack;
    if (state.paused && state.unacked < PORT_WINDOW / 2) {
      state.paused = false;
      state.link?.stream.resume();
    }
  }

  private clientBytes(session: Session, state: PortState, bytes: Buffer): void {
    const link = state.link;
    if (state.phase === 'waiting' || link === null) {
      this.end(session, 'closed', 'The viewer sent data before the session was ready');
      return;
    }
    if (state.phase === 'proxy') {
      this.toServer(session, state, bytes);
      return;
    }
    state.inbox = Buffer.concat([state.inbox, bytes]);
    for (;;) {
      if (state.phase === 'version') {
        if (state.inbox.length < 12) return;
        if (!state.inbox.subarray(0, 12).equals(SERVER_BANNER)) {
          this.end(session, 'closed', 'The viewer did not answer with RFB 3.8');
          return;
        }
        state.inbox = state.inbox.subarray(12);
        state.phase = 'security';
        this.post(session, state, SECURITY_LIST_NONE);
      } else if (state.phase === 'security') {
        if (state.inbox.length < 1) return;
        if (state.inbox[0] !== 1) {
          this.end(session, 'closed', 'The viewer chose a sign-in method it was not offered');
          return;
        }
        state.inbox = state.inbox.subarray(1);
        state.phase = 'clientinit';
        this.post(session, state, SECURITY_OK);
      } else if (state.phase === 'clientinit') {
        if (state.inbox.length < 1) return;
        const rest = state.inbox.subarray(1);
        state.inbox = Buffer.alloc(0);
        state.phase = 'proxy';
        state.filter = new ClientFilter(() => session.options);
        this.post(session, state, session.init!.bytes);
        link.startSink((chunk) => this.post(session, state, chunk));
        if (!state.paused) link.stream.resume();
        if (rest.length > 0) this.toServer(session, state, rest);
        return;
      } else {
        return;
      }
    }
  }

  private toServer(session: Session, state: PortState, bytes: Buffer): void {
    let out: Buffer;
    try {
      out = state.filter!.push(bytes);
    } catch (error) {
      if (!(error instanceof FilterError)) throw error;
      this.end(
        session,
        'closed',
        `The viewer sent a message that is not allowed: ${error.message}`,
      );
      return;
    }
    if (out.length > 0) this.writeServer(session, state.link!, out);
  }

  private writeServer(session: Session, link: ServerLink, bytes: Buffer): void {
    if (!link.write(bytes)) this.end(session, 'lost', 'The server stopped reading');
  }

  /** Posts bytes to the tab in chunks, and stops reading the server while too much is unacknowledged. */
  private post(session: Session, state: PortState, bytes: Buffer): void {
    if (state.retired || session.state === 'ended') return;
    for (let offset = 0; offset < bytes.length; offset += PORT_MAX_CHUNK) {
      const piece = bytes.subarray(offset, offset + PORT_MAX_CHUNK);
      const chunk = new ArrayBuffer(piece.length);
      new Uint8Array(chunk).set(piece);
      state.port.postMessage(chunk);
      state.unacked += piece.length;
    }
    if (!state.paused && state.unacked > PORT_WINDOW) {
      state.paused = true;
      state.link?.stream.pause();
    }
  }

  private setOptions(sessionId: string, options: VncSessionOptions): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    const wasViewOnly = session.options.viewOnly;
    session.options = { ...options };
    const served = session.served;
    if (wasViewOnly || !options.viewOnly || served?.filter == null || served.link === null) return;
    const release = served.filter.release();
    if (release.length > 0) this.writeServer(session, served.link, release);
  }

  /** Ends a session: one closed event, every stream and port closed, the password wiped. */
  private end(session: Session, reason: VncCloseReason, message?: string): void {
    if (session.state === 'ended') return;
    session.state = 'ended';
    this.sessions.delete(session.id);
    this.remember(session.id);
    const ask = session.ask;
    session.ask = null;
    ask?.resolve(null);
    session.key?.fill(0);
    session.key = null;
    session.link?.destroy();
    session.link = null;
    for (const link of session.signingIn) link.destroy();
    session.signingIn.clear();
    for (const state of session.ports) {
      state.retired = true;
      state.port.close();
    }
    session.ports.clear();
    session.served = null;
    session.waiting = null;
    this.emit({
      type: 'closed',
      sessionId: session.id,
      reason,
      ...(message === undefined ? {} : { message: message.slice(0, 1000) }),
    });
  }
}
