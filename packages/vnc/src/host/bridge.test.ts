import { EventEmitter } from 'node:events';
import {
  connect as netConnect,
  createServer,
  type AddressInfo,
  type Server,
  type Socket,
} from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  RemoteHostExtension,
  RemoteHostExtensionContext,
  RemoteHostPort,
  TunnelStream,
} from '@boafodesk/contracts';
import {
  bridgeEventSchema,
  PORT_MAX_CHUNK,
  PORT_WINDOW,
  type BridgeEvent,
  type BridgeRequest,
  type BridgeRoute,
} from '../shared/host-protocol';
import { startRfbStub, type RfbStub, type RfbStubOptions } from '../test-support/rfb-stub';
import { createVncBridge, HANDSHAKE_TIMEOUT_MS, MAX_SESSIONS } from './bridge';
import { EXTENDED_CLIPBOARD_ENCODING, EXTENDED_MOUSE_BUTTONS_ENCODING } from './filter';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  while (cleanups.length > 0) await cleanups.pop()?.();
});

/** Polls without timers, so it also works while setTimeout is faked. */
async function until(predicate: () => boolean, what = 'condition', ms = 5000): Promise<void> {
  const start = performance.now();
  while (!predicate()) {
    if (performance.now() - start > ms) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

async function settle(ms = 100): Promise<void> {
  const start = performance.now();
  while (performance.now() - start < ms) await new Promise((resolve) => setImmediate(resolve));
}

/** The tab's end of a MessagePort pair. The bridge gets `bridgePort`. */
class TabEnd {
  private buffer = Buffer.alloc(0);
  received = 0;
  closed = false;
  readonly bridgePort: BridgePort;

  constructor() {
    this.bridgePort = new BridgePort(this);
  }

  receive(message: unknown): void {
    if (!(message instanceof ArrayBuffer)) throw new Error('The bridge posted a non-ArrayBuffer');
    if (message.byteLength > PORT_MAX_CHUNK) throw new Error('The bridge posted a chunk too large');
    this.buffer = Buffer.concat([this.buffer, Buffer.from(message)]);
    this.received += message.byteLength;
  }

  async read(size: number): Promise<Buffer> {
    await until(() => this.buffer.length >= size, `${size} bytes on the port`);
    const out = this.buffer.subarray(0, size);
    this.buffer = this.buffer.subarray(size);
    return out;
  }

  get buffered(): number {
    return this.buffer.length;
  }

  send(bytes: Uint8Array): void {
    const chunk = new ArrayBuffer(bytes.length);
    new Uint8Array(chunk).set(bytes);
    this.bridgePort.deliver(chunk);
  }

  ack(n: number): void {
    this.bridgePort.deliver({ ack: n });
  }

  /** The tab side closes: the bridge's port gets 'close'. */
  close(): void {
    this.bridgePort.peerClosed();
  }
}

/** A RemoteHostPort fake that queues messages until start(), like Electron's MessagePortMain. */
class BridgePort extends EventEmitter implements RemoteHostPort {
  started = false;
  closed = false;
  private queue: unknown[] = [];

  constructor(private readonly tab: TabEnd) {
    super();
  }

  postMessage(message: unknown): void {
    if (!this.closed) this.tab.receive(message);
  }

  start(): void {
    this.started = true;
    const queued = this.queue;
    this.queue = [];
    for (const data of queued) this.deliver(data);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.tab.closed = true;
    setImmediate(() => this.emit('close'));
  }

  deliver(data: unknown): void {
    if (this.closed) return;
    if (!this.started) {
      this.queue.push(data);
      return;
    }
    setImmediate(() => {
      if (!this.closed) this.emit('message', { data });
    });
  }

  peerClosed(): void {
    if (this.closed) return;
    this.closed = true;
    this.tab.closed = true;
    setImmediate(() => this.emit('close'));
  }
}

interface Harness {
  bridge: RemoteHostExtension;
  events: BridgeEvent[];
  tunnels: { connectionId: string; host: string; port: number }[];
  send(request: BridgeRequest, ports?: RemoteHostPort[]): void;
  waitEvent(predicate: (event: BridgeEvent) => boolean, what?: string): Promise<BridgeEvent>;
  closedEvents(sessionId: string): BridgeEvent[];
}

function harness(openTunnel?: RemoteHostExtensionContext['openTunnel']): Harness {
  const events: BridgeEvent[] = [];
  const tunnels: Harness['tunnels'] = [];
  const context: RemoteHostExtensionContext = {
    emit: (event) => events.push(bridgeEventSchema.parse(event)),
    openSftp: () => Promise.reject(new Error('No SFTP in these tests')),
    openTunnel: (connectionId, host, port) => {
      tunnels.push({ connectionId, host, port });
      if (openTunnel) return openTunnel(connectionId, host, port);
      return new Promise<TunnelStream>((resolve, reject) => {
        const socket = netConnect({ host, port });
        socket.once('error', reject);
        socket.once('connect', () => resolve(socket));
      });
    },
  };
  const bridge = createVncBridge(context);
  cleanups.push(() => bridge.shutdown());
  return {
    bridge,
    events,
    tunnels,
    send: (request, ports = []) => bridge.handle(request, ports),
    async waitEvent(predicate, what = 'event') {
      await until(() => events.some(predicate), what);
      return events.find(predicate)!;
    },
    closedEvents: (sessionId) =>
      events.filter((e) => e.type === 'closed' && e.sessionId === sessionId),
  };
}

async function stub(options: Partial<RfbStubOptions> = {}): Promise<RfbStub> {
  const server = await startRfbStub({ width: 64, height: 48, name: 'Test desktop', ...options });
  cleanups.push(() => server.close());
  return server;
}

/** Plays noVNC's side of the handshake on the tab's port. Returns the ServerInit. */
async function novncHandshake(
  tab: TabEnd,
): Promise<{ width: number; height: number; name: string }> {
  expect((await tab.read(12)).toString('latin1')).toBe('RFB 003.008\n');
  tab.send(Buffer.from('RFB 003.008\n', 'latin1'));
  expect([...(await tab.read(2))]).toEqual([1, 1]);
  tab.send(Buffer.from([1]));
  expect([...(await tab.read(4))]).toEqual([0, 0, 0, 0]);
  tab.send(Buffer.from([1]));
  const head = await tab.read(24);
  const name = (await tab.read(head.readUInt32BE(20))).toString('utf8');
  return { width: head.readUInt16BE(0), height: head.readUInt16BE(2), name };
}

const keyEvent = (down: boolean, key: number): Buffer => {
  const b = Buffer.alloc(8);
  b[0] = 4;
  b[1] = down ? 1 : 0;
  b.writeUInt32BE(key, 4);
  return b;
};
const pointerEvent = (mask: number, x: number, y: number): Buffer => {
  const b = Buffer.alloc(6);
  b[0] = 5;
  b[1] = mask;
  b.writeUInt16BE(x, 2);
  b.writeUInt16BE(y, 4);
  return b;
};
const cutText = (value: string): Buffer => {
  const body = Buffer.from(value, 'latin1');
  const b = Buffer.alloc(8);
  b[0] = 6;
  b.writeInt32BE(body.length, 4);
  return Buffer.concat([b, body]);
};
const updateRequest = (): Buffer => Buffer.from([3, 1, 0, 0, 0, 0, 0, 10, 0, 10]);
const setEncodings = (encodings: number[]): Buffer => {
  const b = Buffer.alloc(4 + 4 * encodings.length);
  b[0] = 2;
  b.writeUInt16BE(encodings.length, 2);
  encodings.forEach((e, i) => b.writeInt32BE(e, 4 + 4 * i));
  return b;
};

const direct = { kind: 'direct' } as const;
let counter = 0;
const newId = (): string => `session-${++counter}`;

/** Opens a session to the stub, answers the password if asked, and attaches a tab. */
async function openReady(
  h: Harness,
  server: RfbStub,
  options: { password?: string; route?: BridgeRoute } = {},
): Promise<{ sessionId: string; tab: TabEnd }> {
  const sessionId = newId();
  h.send({
    op: 'open',
    sessionId,
    host: server.host,
    port: server.port,
    route: options.route ?? direct,
  });
  if (options.password !== undefined) {
    const ask = await h.waitEvent((e) => e.type === 'ask' && e.sessionId === sessionId, 'ask');
    if (ask.type !== 'ask') throw new Error('unreachable');
    h.send({ op: 'password', sessionId, requestId: ask.requestId, password: options.password });
  }
  await h.waitEvent(
    (e) => e.type === 'status' && e.sessionId === sessionId && e.state === 'ready',
    'ready',
  );
  const tab = new TabEnd();
  h.send({ op: 'attach', sessionId }, [tab.bridgePort]);
  await novncHandshake(tab);
  return { sessionId, tab };
}

async function listen(handler: (socket: Socket) => void): Promise<Server & { port: number }> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));
  return Object.assign(server, { port: (server.address() as AddressInfo).port });
}

describe('sign-in', () => {
  it('connects without a password and serves noVNC the real ServerInit', async () => {
    const h = harness();
    const server = await stub();
    const sessionId = newId();
    h.send({ op: 'open', sessionId, host: server.host, port: server.port, route: direct });
    const ready = await h.waitEvent((e) => e.type === 'status' && e.state === 'ready');
    expect(ready).toMatchObject({ desktopName: 'Test desktop' });
    expect(h.events.map((e) => (e.type === 'status' ? e.state : e.type))).toEqual([
      'connecting',
      'authenticating',
      'ready',
    ]);
    const tab = new TabEnd();
    h.send({ op: 'attach', sessionId }, [tab.bridgePort]);
    expect(tab.bridgePort.started).toBe(true);
    expect(await novncHandshake(tab)).toEqual({ width: 64, height: 48, name: 'Test desktop' });
    tab.send(updateRequest());
    await server.waitFor(() => server.messages.some((m) => m.kind === 'FramebufferUpdateRequest'));
    server.sendCutText('from server');
    const cut = await tab.read(8 + 11);
    expect(cut.subarray(8).toString('latin1')).toBe('from server');
  });

  it('signs in with VNC Authentication and never emits the password', async () => {
    const h = harness();
    const server = await stub({ password: 'hunter22' });
    const sessionId = newId();
    h.send({ op: 'open', sessionId, host: server.host, port: server.port, route: direct });
    const ask = await h.waitEvent((e) => e.type === 'ask');
    expect(ask).toMatchObject({ sessionId, retry: false });
    if (ask.type !== 'ask') throw new Error('unreachable');
    h.send({ op: 'password', sessionId, requestId: ask.requestId, password: 'hunter22' });
    await h.waitEvent((e) => e.type === 'status' && e.state === 'ready');
    expect(h.events).toContainEqual({ type: 'passwordOk', sessionId, requestId: ask.requestId });
    expect(server.authAttempts).toEqual([true]);
    expect(JSON.stringify(h.events)).not.toContain('hunter22');
  });

  it('ignores a password answer with the wrong request id', async () => {
    const h = harness();
    const server = await stub({ password: 'pw' });
    const sessionId = newId();
    h.send({ op: 'open', sessionId, host: server.host, port: server.port, route: direct });
    const ask = await h.waitEvent((e) => e.type === 'ask');
    if (ask.type !== 'ask') throw new Error('unreachable');
    h.send({ op: 'password', sessionId, requestId: 'other', password: 'pw' });
    await settle(50);
    expect(server.authAttempts).toEqual([]);
    h.send({ op: 'password', sessionId, requestId: ask.requestId, password: 'pw' });
    await h.waitEvent((e) => e.type === 'status' && e.state === 'ready');
  });

  it('ends with auth-failed on a wrong password and does not try again', async () => {
    const h = harness();
    const server = await stub({ password: 'right' });
    const sessionId = newId();
    h.send({ op: 'open', sessionId, host: server.host, port: server.port, route: direct });
    const ask = await h.waitEvent((e) => e.type === 'ask');
    if (ask.type !== 'ask') throw new Error('unreachable');
    h.send({ op: 'password', sessionId, requestId: ask.requestId, password: 'wrong' });
    const closed = await h.waitEvent((e) => e.type === 'closed');
    expect(closed).toMatchObject({ reason: 'auth-failed', message: 'Authentication failed' });
    await settle(100);
    expect(server.authAttempts).toEqual([false]);
    expect(server.connectionCount).toBe(1);
    expect(h.events.filter((e) => e.type === 'ask')).toHaveLength(1);
    expect(h.events.some((e) => e.type === 'passwordOk')).toBe(false);
  });

  it('ends with closed when the user cancels the prompt', async () => {
    const h = harness();
    const server = await stub({ password: 'pw' });
    const sessionId = newId();
    h.send({ op: 'open', sessionId, host: server.host, port: server.port, route: direct });
    const ask = await h.waitEvent((e) => e.type === 'ask');
    if (ask.type !== 'ask') throw new Error('unreachable');
    h.send({ op: 'password', sessionId, requestId: ask.requestId, password: null });
    expect(await h.waitEvent((e) => e.type === 'closed')).toMatchObject({ reason: 'closed' });
    await server.waitFor(() => server.clientCount === 0);
    expect(server.authAttempts).toEqual([]);
  });

  it('ends with unsupported-auth when only other sign-in methods are offered', async () => {
    const h = harness();
    const server = await stub({ securityTypes: [16, 19] });
    h.send({ op: 'open', sessionId: newId(), host: server.host, port: server.port, route: direct });
    expect(await h.waitEvent((e) => e.type === 'closed')).toMatchObject({
      reason: 'unsupported-auth',
    });
  });

  it('prefers None when a server offers both None and a password', async () => {
    const h = harness();
    const server = await stub({ password: 'pw', securityTypes: [2, 1] });
    h.send({ op: 'open', sessionId: newId(), host: server.host, port: server.port, route: direct });
    await h.waitEvent((e) => e.type === 'status' && e.state === 'ready');
    expect(h.events.some((e) => e.type === 'ask')).toBe(false);
  });

  it('ends with not-vnc when the banner is not RFB', async () => {
    const h = harness();
    const server = await listen((socket) => socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'));
    h.send({ op: 'open', sessionId: newId(), host: '127.0.0.1', port: server.port, route: direct });
    expect(await h.waitEvent((e) => e.type === 'closed')).toMatchObject({ reason: 'not-vnc' });
  });

  it('ends with not-vnc for an RFB version it does not know', async () => {
    const h = harness();
    const server = await stub({ version: '002.000' });
    h.send({ op: 'open', sessionId: newId(), host: server.host, port: server.port, route: direct });
    expect(await h.waitEvent((e) => e.type === 'closed')).toMatchObject({ reason: 'not-vnc' });
  });

  it('ends with unreachable when nothing listens', async () => {
    const h = harness();
    const server = await listen(() => undefined);
    const port = server.port;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    h.send({ op: 'open', sessionId: newId(), host: '127.0.0.1', port, route: direct });
    expect(await h.waitEvent((e) => e.type === 'closed')).toMatchObject({ reason: 'unreachable' });
  });

  it.each([
    ['003.003', 'pw'],
    ['003.003', undefined],
    ['003.007', 'pw'],
    ['003.007', undefined],
    ['004.001', 'pw'],
  ])('signs in to a %s server (password %s)', async (version, password) => {
    const h = harness();
    const server = await stub({ version, password: password ?? null });
    const { tab } = await openReady(h, server, password === undefined ? {} : { password });
    tab.send(updateRequest());
    await server.waitFor(() => server.messages.some((m) => m.kind === 'FramebufferUpdateRequest'));
  });

  it('ends with unsupported-auth for a 3.3 server that picks another method', async () => {
    const h = harness();
    const server = await stub({ version: '003.003', securityTypes: [16] });
    h.send({ op: 'open', sessionId: newId(), host: server.host, port: server.port, route: direct });
    expect(await h.waitEvent((e) => e.type === 'closed')).toMatchObject({
      reason: 'unsupported-auth',
    });
  });

  it('cleans and caps the desktop name', async () => {
    const h = harness();
    const server = await stub({ name: `my\u0007desk\n${'x'.repeat(400)}` });
    const sessionId = newId();
    h.send({ op: 'open', sessionId, host: server.host, port: server.port, route: direct });
    const ready = await h.waitEvent((e) => e.type === 'status' && e.state === 'ready');
    const expected = `mydesk${'x'.repeat(250)}`;
    expect(ready).toMatchObject({ desktopName: expected });
    const tab = new TabEnd();
    h.send({ op: 'attach', sessionId }, [tab.bridgePort]);
    expect((await novncHandshake(tab)).name).toBe(expected);
  });

  it('ends the session for a framebuffer larger than the cap', async () => {
    const h = harness();
    const server = await stub({ width: 20_000 });
    h.send({ op: 'open', sessionId: newId(), host: server.host, port: server.port, route: direct });
    expect(await h.waitEvent((e) => e.type === 'closed')).toMatchObject({ reason: 'not-vnc' });
  });

  it('serves a tab that attached before the session was ready', async () => {
    const h = harness();
    const server = await stub({ password: 'pw' });
    const sessionId = newId();
    h.send({ op: 'open', sessionId, host: server.host, port: server.port, route: direct });
    const tab = new TabEnd();
    h.send({ op: 'attach', sessionId }, [tab.bridgePort]);
    const ask = await h.waitEvent((e) => e.type === 'ask');
    if (ask.type !== 'ask') throw new Error('unreachable');
    await settle(30);
    expect(tab.received).toBe(0);
    h.send({ op: 'password', sessionId, requestId: ask.requestId, password: 'pw' });
    expect((await novncHandshake(tab)).name).toBe('Test desktop');
  });
});

describe('timeouts', () => {
  it('ends with not-vnc when the server never sends a banner', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    let connected = false;
    const server = await listen(() => {
      connected = true;
    });
    const h = harness();
    h.send({ op: 'open', sessionId: newId(), host: '127.0.0.1', port: server.port, route: direct });
    await until(() => connected, 'connection');
    await settle(20);
    vi.advanceTimersByTime(HANDSHAKE_TIMEOUT_MS - 100);
    await settle(20);
    expect(h.events.some((e) => e.type === 'closed')).toBe(false);
    vi.advanceTimersByTime(200);
    expect(await h.waitEvent((e) => e.type === 'closed')).toMatchObject({ reason: 'not-vnc' });
  });

  it('ends with unreachable when the tunnel never opens', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const h = harness(() => new Promise<TunnelStream>(() => undefined));
    h.send({
      op: 'open',
      sessionId: newId(),
      host: '127.0.0.1',
      port: 5900,
      route: { kind: 'ssh', connectionId: 'conn-1' },
    });
    await settle(20);
    vi.advanceTimersByTime(HANDSHAKE_TIMEOUT_MS + 1);
    expect(await h.waitEvent((e) => e.type === 'closed')).toMatchObject({ reason: 'unreachable' });
  });

  it('does not count the time the user takes to type the password', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const h = harness();
    const server = await stub({ password: 'pw' });
    const sessionId = newId();
    h.send({ op: 'open', sessionId, host: server.host, port: server.port, route: direct });
    const ask = await h.waitEvent((e) => e.type === 'ask');
    if (ask.type !== 'ask') throw new Error('unreachable');
    vi.advanceTimersByTime(HANDSHAKE_TIMEOUT_MS * 6);
    await settle(20);
    expect(h.events.some((e) => e.type === 'closed')).toBe(false);
    h.send({ op: 'password', sessionId, requestId: ask.requestId, password: 'pw' });
    await h.waitEvent((e) => e.type === 'status' && e.state === 'ready');
  });
});

describe('filter on the live stream', () => {
  it('drops key, pointer and clipboard while view-only and passes them in control', async () => {
    const h = harness();
    const server = await stub();
    const { sessionId, tab } = await openReady(h, server);
    tab.send(Buffer.concat([keyEvent(true, 65), pointerEvent(1, 3, 4), cutText('nope')]));
    tab.send(updateRequest());
    await server.waitFor(() => server.messages.length > 0);
    await settle(30);
    expect(server.messages.map((m) => m.kind)).toEqual(['FramebufferUpdateRequest']);

    h.send({ op: 'options', sessionId, options: { viewOnly: false, clipboardToServer: false } });
    tab.send(Buffer.concat([keyEvent(true, 66), keyEvent(false, 66), cutText('still no')]));
    tab.send(pointerEvent(0, 5, 6));
    await server.waitFor(() => server.messages.some((m) => m.kind === 'PointerEvent'));
    await settle(30);
    expect(server.messages.map((m) => m.kind)).toEqual([
      'FramebufferUpdateRequest',
      'KeyEvent',
      'KeyEvent',
      'PointerEvent',
    ]);

    h.send({ op: 'options', sessionId, options: { viewOnly: false, clipboardToServer: true } });
    tab.send(cutText('yes'));
    await server.waitFor(() => server.messages.some((m) => m.kind === 'ClientCutText'));
    expect(Buffer.from(server.messages.at(-1)!.bytes).subarray(8).toString()).toBe('yes');
  });

  it('releases held keys and buttons when switching to view-only', async () => {
    const h = harness();
    const server = await stub();
    const { sessionId, tab } = await openReady(h, server);
    h.send({ op: 'options', sessionId, options: { viewOnly: false, clipboardToServer: false } });
    tab.send(Buffer.concat([keyEvent(true, 0xffe3), keyEvent(true, 99), pointerEvent(1, 10, 20)]));
    await server.waitFor(() => server.messages.length === 3);
    h.send({ op: 'options', sessionId, options: { viewOnly: true, clipboardToServer: false } });
    await server.waitFor(() => server.messages.length === 6);
    expect(server.messages.slice(3).map((m) => Buffer.from(m.bytes).toString('hex'))).toEqual([
      keyEvent(false, 0xffe3).toString('hex'),
      keyEvent(false, 99).toString('hex'),
      pointerEvent(0, 10, 20).toString('hex'),
    ]);
  });

  it('strips extended mouse buttons and, while off, the extended clipboard', async () => {
    const h = harness();
    const server = await stub({ offerExtended: true });
    const { sessionId, tab } = await openReady(h, server);
    const list = [7, EXTENDED_MOUSE_BUTTONS_ENCODING, EXTENDED_CLIPBOARD_ENCODING, 0];
    tab.send(setEncodings(list));
    await server.waitFor(() => server.messages.length === 1);
    expect(Buffer.from(server.messages[0]!.bytes).equals(setEncodings([7, 0]))).toBe(true);

    h.send({ op: 'options', sessionId, options: { viewOnly: false, clipboardToServer: true } });
    tab.send(setEncodings(list));
    await server.waitFor(() => server.messages.length === 2);
    const second = setEncodings([7, EXTENDED_CLIPBOARD_ENCODING, 0]);
    expect(Buffer.from(server.messages[1]!.bytes).equals(second)).toBe(true);
    // The stub answers the extended clipboard with its capabilities, passed through untouched.
    const caps = await tab.read(16);
    expect(caps[0]).toBe(3);
    expect(caps.readInt32BE(4)).toBe(-8);
  });

  it.each([
    ['an unknown message type', Buffer.from([9, 0, 0, 0])],
    ['too many encodings', Buffer.from([2, 0, 0, 65])],
    ['a QEMU message other than key events', Buffer.from([255, 1, 0, 0])],
    ['an oversize clipboard text', Buffer.from([6, 0, 0, 0, 0x7f, 0xff, 0xff, 0xff])],
  ])('ends the session on %s and passes nothing of it on', async (_name, bytes) => {
    const h = harness();
    const server = await stub();
    const { sessionId, tab } = await openReady(h, server);
    h.send({ op: 'options', sessionId, options: { viewOnly: false, clipboardToServer: true } });
    tab.send(bytes);
    expect(await h.waitEvent((e) => e.type === 'closed')).toMatchObject({ reason: 'closed' });
    await server.waitFor(() => server.clientCount === 0);
    expect(server.messages).toEqual([]);
    expect(tab.closed).toBe(true);
  });
});

describe('port protocol', () => {
  it.each([
    ['a string', 'hello'],
    ['an object', { data: 1 }],
    ['an ack of zero', { ack: 0 }],
    ['a chunk over the limit', new ArrayBuffer(PORT_MAX_CHUNK + 1)],
    ['an ack for bytes never sent', { ack: 1_000_000 }],
  ])('ends the session when the tab sends %s', async (_name, data) => {
    const h = harness();
    const server = await stub();
    const { sessionId, tab } = await openReady(h, server);
    tab.bridgePort.deliver(data);
    const closed = await h.waitEvent((e) => e.type === 'closed' && e.sessionId === sessionId);
    expect(closed).toMatchObject({ reason: 'closed' });
    expect(tab.closed).toBe(true);
  });

  it('accepts Uint8Array chunks from the tab', async () => {
    const h = harness();
    const server = await stub();
    const { tab } = await openReady(h, server);
    tab.bridgePort.deliver(new Uint8Array(updateRequest()));
    await server.waitFor(() => server.messages.length === 1);
  });

  it('ends the session when the viewer does not answer with RFB 3.8', async () => {
    const h = harness();
    const server = await stub();
    const sessionId = newId();
    h.send({ op: 'open', sessionId, host: server.host, port: server.port, route: direct });
    await h.waitEvent((e) => e.type === 'status' && e.state === 'ready');
    const tab = new TabEnd();
    h.send({ op: 'attach', sessionId }, [tab.bridgePort]);
    await tab.read(12);
    tab.send(Buffer.from('RFB 003.003\n'));
    expect(await h.waitEvent((e) => e.type === 'closed')).toMatchObject({ reason: 'closed' });
  });

  it('stops reading the server above the window and resumes after acks', async () => {
    const h = harness();
    const server = await stub({ width: 1500, height: 1500 });
    const { tab } = await openReady(h, server);
    const handshakeBytes = tab.received;
    server.sendFramebufferUpdate();
    server.sendFramebufferUpdate();
    const total = 2 * (16 + 1500 * 1500 * 4);
    await until(() => tab.received > PORT_WINDOW, 'a full window');
    await settle(200);
    const stalled = tab.received;
    await settle(100);
    expect(tab.received).toBe(stalled);
    expect(stalled - handshakeBytes).toBeLessThan(total);
    expect(stalled).toBeLessThan(PORT_WINDOW + 4 * PORT_MAX_CHUNK);

    let acked = 0;
    while (tab.received - handshakeBytes < total) {
      const pending = tab.received - acked;
      if (pending > 0) {
        const n = Math.min(pending, PORT_WINDOW);
        tab.ack(n);
        acked += n;
      }
      await settle(10);
    }
    expect(tab.received - handshakeBytes).toBe(total);
  }, 20_000);

  it('keeps the session when the tab closes its port and signs in again on the next attach', async () => {
    const h = harness();
    const server = await stub({ password: 'kept' });
    const { sessionId, tab } = await openReady(h, server, { password: 'kept' });
    tab.close();
    // The stream it was served from is dropped, the session stays.
    await server.waitFor(() => server.clientCount === 0);
    await settle(30);
    expect(h.closedEvents(sessionId)).toEqual([]);

    const next = new TabEnd();
    h.send({ op: 'attach', sessionId }, [next.bridgePort]);
    expect(await novncHandshake(next)).toMatchObject({ name: 'Test desktop' });
    expect(server.authAttempts).toEqual([true, true]);
    expect(h.events.filter((e) => e.type === 'ask')).toHaveLength(1);
    expect(server.connectionCount).toBe(2);
    expect(server.signedInCount).toBe(1);
  });

  it('ends with lost when the server drops the connection', async () => {
    const h = harness();
    const server = await stub();
    const { tab } = await openReady(h, server);
    server.disconnectAll();
    expect(await h.waitEvent((e) => e.type === 'closed')).toMatchObject({ reason: 'lost' });
    expect(tab.closed).toBe(true);
  });

  it('closes extra ports on an attach with more than one port', async () => {
    const h = harness();
    const server = await stub();
    const sessionId = newId();
    h.send({ op: 'open', sessionId, host: server.host, port: server.port, route: direct });
    await h.waitEvent((e) => e.type === 'status' && e.state === 'ready');
    const a = new TabEnd();
    const b = new TabEnd();
    h.send({ op: 'attach', sessionId }, [a.bridgePort, b.bridgePort]);
    expect(a.closed && b.closed).toBe(true);
    h.send({ op: 'attach', sessionId }, []);
    expect(h.closedEvents(sessionId)).toEqual([]);
  });
});

describe('moving the tab to another window', () => {
  it('opens a new stream with the kept password and closes the old one', async () => {
    const h = harness();
    const server = await stub({ password: 'pw' });
    const { sessionId, tab: oldTab } = await openReady(h, server, { password: 'pw' });
    h.send({ op: 'options', sessionId, options: { viewOnly: false, clipboardToServer: false } });
    const newTab = new TabEnd();
    h.send({ op: 'attach', sessionId }, [newTab.bridgePort]);
    expect((await novncHandshake(newTab)).name).toBe('Test desktop');
    expect(oldTab.closed).toBe(true);
    expect(h.events.filter((e) => e.type === 'ask')).toHaveLength(1);
    expect(server.authAttempts).toEqual([true, true]);
    await server.waitFor(() => server.clientCount === 1);
    newTab.send(keyEvent(true, 65));
    await server.waitFor(() => server.messages.length === 1);
    expect(server.messages[0]).toMatchObject({ kind: 'KeyEvent', client: 2 });
    expect(h.closedEvents(sessionId)).toEqual([]);
  });

  it.each(['reason', 'close'] as const)(
    'closes the old stream first when the server refuses a second viewer (%s)',
    async (refuseSecondClient) => {
      const h = harness();
      const server = await stub({ password: 'pw', refuseSecondClient });
      const { sessionId, tab: oldTab } = await openReady(h, server, { password: 'pw' });
      const newTab = new TabEnd();
      h.send({ op: 'attach', sessionId }, [newTab.bridgePort]);
      await novncHandshake(newTab);
      expect(oldTab.closed).toBe(true);
      // 3, or more when the server is slow to see the old viewer go.
      expect(server.connectionCount).toBeGreaterThanOrEqual(3);
      expect(server.authAttempts).toEqual([true, true]);
      expect(h.closedEvents(sessionId)).toEqual([]);
    },
  );

  it('tries again while the server still counts the dropped viewer', async () => {
    const h = harness();
    const server = await stub({
      password: 'pw',
      refuseSecondClient: 'reason',
      forgetViewerAfterMs: 300,
    });
    const { sessionId, tab: oldTab } = await openReady(h, server, { password: 'pw' });
    const newTab = new TabEnd();
    h.send({ op: 'attach', sessionId }, [newTab.bridgePort]);
    expect((await novncHandshake(newTab)).name).toBe('Test desktop');
    expect(oldTab.closed).toBe(true);
    expect(server.connectionCount).toBeGreaterThan(3);
    expect(h.closedEvents(sessionId)).toEqual([]);
  });

  it('ends with auth-failed when the kept password stops working, without asking', async () => {
    const h = harness();
    const server = await stub({ password: 'pw' });
    const { sessionId, tab: oldTab } = await openReady(h, server, { password: 'pw' });
    server.setPassword('changed');
    const newTab = new TabEnd();
    h.send({ op: 'attach', sessionId }, [newTab.bridgePort]);
    expect(await h.waitEvent((e) => e.type === 'closed')).toMatchObject({ reason: 'auth-failed' });
    expect(h.events.filter((e) => e.type === 'ask')).toHaveLength(1);
    expect(server.authAttempts).toEqual([true, false]);
    expect(oldTab.closed && newTab.closed).toBe(true);
  });

  it('ignores the close of a port that a newer attach replaced', async () => {
    const h = harness();
    const server = await stub();
    const { sessionId, tab: oldTab } = await openReady(h, server);
    const newTab = new TabEnd();
    h.send({ op: 'attach', sessionId }, [newTab.bridgePort]);
    oldTab.close();
    await novncHandshake(newTab);
    await settle(30);
    expect(h.closedEvents(sessionId)).toEqual([]);
  });

  it('opens a new tunnel on the same SSH connection', async () => {
    const h = harness();
    const server = await stub();
    const route = { kind: 'ssh', connectionId: 'conn-1' } as const;
    const { sessionId } = await openReady(h, server, { route });
    const newTab = new TabEnd();
    h.send({ op: 'attach', sessionId }, [newTab.bridgePort]);
    await novncHandshake(newTab);
    expect(h.tunnels).toEqual([
      { connectionId: 'conn-1', host: server.host, port: server.port },
      { connectionId: 'conn-1', host: server.host, port: server.port },
    ]);
  });
});

describe('session lifetime', () => {
  it('ends tunnelled sessions when their SSH connection closes', async () => {
    const h = harness();
    const server = await stub();
    const a = await openReady(h, server, { route: { kind: 'ssh', connectionId: 'conn-1' } });
    const b = await openReady(h, server, { route: { kind: 'ssh', connectionId: 'conn-2' } });
    const c = await openReady(h, server);
    h.bridge.connectionClosed('conn-1');
    expect(h.closedEvents(a.sessionId)).toEqual([
      {
        type: 'closed',
        sessionId: a.sessionId,
        reason: 'lost',
        message: 'The SSH connection closed',
      },
    ]);
    expect(h.closedEvents(b.sessionId)).toEqual([]);
    expect(h.closedEvents(c.sessionId)).toEqual([]);
    expect(a.tab.closed).toBe(true);
  });

  it('answers requests for an unknown session once and closes their ports', async () => {
    const h = harness();
    const tab = new TabEnd();
    h.send({ op: 'attach', sessionId: 'nobody' }, [tab.bridgePort]);
    h.send({ op: 'password', sessionId: 'nobody', requestId: 'r', password: 'pw' });
    h.send({ op: 'attach', sessionId: 'nobody' }, [new TabEnd().bridgePort]);
    h.send({ op: 'close', sessionId: 'nobody' });
    h.send({
      op: 'options',
      sessionId: 'nobody',
      options: { viewOnly: false, clipboardToServer: true },
    });
    expect(tab.closed).toBe(true);
    expect(h.events).toEqual([
      { type: 'closed', sessionId: 'nobody', reason: 'closed', message: 'No such VNC session' },
    ]);
  });

  it('sends exactly one closed event per session', async () => {
    const h = harness();
    const server = await stub();
    const { sessionId, tab } = await openReady(h, server);
    h.send({ op: 'close', sessionId });
    h.send({ op: 'close', sessionId });
    h.send({ op: 'attach', sessionId }, [new TabEnd().bridgePort]);
    tab.close();
    await settle(30);
    expect(h.closedEvents(sessionId)).toEqual([{ type: 'closed', sessionId, reason: 'closed' }]);
    await server.waitFor(() => server.clientCount === 0);
  });

  it('ignores malformed requests and closes their ports', () => {
    const h = harness();
    const tab = new TabEnd();
    h.bridge.handle({ op: 'open', sessionId: 'x', host: 'bad host', port: 1, route: direct }, [
      tab.bridgePort,
    ]);
    h.bridge.handle('nonsense', []);
    expect(tab.closed).toBe(true);
    expect(h.events).toEqual([]);
  });

  it('caps the number of sessions and ends them all on shutdown', async () => {
    const h = harness(() => new Promise<TunnelStream>(() => undefined));
    const route = { kind: 'ssh', connectionId: 'conn-1' } as const;
    for (let i = 0; i <= MAX_SESSIONS; i += 1) {
      h.send({ op: 'open', sessionId: `cap-${i}`, host: 'h', port: 5900, route });
    }
    expect(h.closedEvents(`cap-${MAX_SESSIONS}`)).toEqual([
      {
        type: 'closed',
        sessionId: `cap-${MAX_SESSIONS}`,
        reason: 'closed',
        message: 'Too many VNC sessions',
      },
    ]);
    await h.bridge.shutdown();
    const closed = h.events.filter((e) => e.type === 'closed');
    expect(closed).toHaveLength(MAX_SESSIONS + 1);
  });
});
