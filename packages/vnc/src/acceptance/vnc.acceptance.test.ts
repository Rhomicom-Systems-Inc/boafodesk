import { EventEmitter } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { connect } from 'node:net';
import type { RemoteHostPort } from '@boafodesk/contracts';
import { RemoteHostService, type HostEvent, type HostRequest } from '@boafodesk/ssh/host';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createVncBridge } from '../host/bridge';
import {
  bridgeEventSchema,
  type BridgeEvent,
  type BridgeRequest,
  type BridgeRoute,
} from '../shared/host-protocol';

/*
 * Drives the real VNC bridge inside RemoteHostService against TigerVNC and
 * OpenSSH in the Docker network of ../../acceptance/compose.yml. Runs only
 * inside that network: `packages/vnc/acceptance/run.sh` starts it and sets
 * BOAFODESK_VNC_ACCEPTANCE=1. The xterm on the VNC server writes every key
 * it gets to /typed/keys, a volume this container reads.
 */

const ENABLED = process.env['BOAFODESK_VNC_ACCEPTANCE'] === '1';
const VNC_HOST = '172.30.98.10';
const VNC_PORT = 5901;
const VNC_PASSWORD = 'acceptance-vnc';
const SSH_HOST = '172.30.98.11';
const TYPED = '/typed/keys';

type ConnectPlan = Extract<HostRequest, { type: 'connect' }>['plan'];

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

async function until(predicate: () => boolean, what: string, ms = 15_000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > ms) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The tab's end of a session port, playing noVNC: it reads what the bridge
 * posts, acknowledges it, and sends client bytes. The bridge gets `port`.
 */
class Viewer {
  private buffer = Buffer.alloc(0);
  readonly port: RemoteHostPort;
  private readonly emitter = new EventEmitter();
  private started = false;
  private readonly queue: unknown[] = [];

  constructor() {
    const emitter = this.emitter;
    this.port = {
      postMessage: (message: unknown) => this.receive(message),
      start: () => {
        this.started = true;
        for (const data of this.queue.splice(0)) this.deliver(data);
      },
      close: () => undefined,
      on: (event: 'message' | 'close', listener: (...args: never[]) => void) => {
        emitter.on(event, listener as (...args: unknown[]) => void);
      },
    } as unknown as RemoteHostPort;
  }

  private receive(message: unknown): void {
    if (!(message instanceof ArrayBuffer)) throw new Error('The bridge posted a non-ArrayBuffer');
    this.buffer = Buffer.concat([this.buffer, Buffer.from(message)]);
    this.deliver({ ack: message.byteLength });
  }

  private deliver(data: unknown): void {
    if (!this.started) {
      this.queue.push(data);
      return;
    }
    setImmediate(() => this.emitter.emit('message', { data }));
  }

  async read(size: number): Promise<Buffer> {
    await until(() => this.buffer.length >= size, `${size} bytes from the bridge`);
    const out = this.buffer.subarray(0, size);
    this.buffer = this.buffer.subarray(size);
    return out;
  }

  send(bytes: Buffer): void {
    const chunk = new ArrayBuffer(bytes.length);
    new Uint8Array(chunk).set(bytes);
    this.deliver(chunk);
  }

  /** noVNC's side of the no-sign-in handshake the bridge plays. Returns the desktop size. */
  async handshake(): Promise<{ width: number; height: number }> {
    expect((await this.read(12)).toString('latin1')).toBe('RFB 003.008\n');
    this.send(Buffer.from('RFB 003.008\n', 'latin1'));
    expect([...(await this.read(2))]).toEqual([1, 1]);
    this.send(Buffer.from([1]));
    expect([...(await this.read(4))]).toEqual([0, 0, 0, 0]);
    this.send(Buffer.from([1]));
    const head = await this.read(24);
    await this.read(head.readUInt32BE(20));
    return { width: head.readUInt16BE(0), height: head.readUInt16BE(2) };
  }
}

/** A non-incremental FramebufferUpdateRequest for a small area. */
const updateRequest = (): Buffer => Buffer.from([3, 0, 0, 0, 0, 0, 0, 16, 0, 16]);

/** A key press and release for a Latin-1 character (its X keysym is its code). */
const keyPress = (char: string): Buffer => {
  const b = Buffer.alloc(16);
  for (const [offset, down] of [
    [0, 1],
    [8, 0],
  ] as const) {
    b[offset] = 4;
    b[offset + 1] = down;
    b.writeUInt32BE(char.charCodeAt(0), offset + 4);
  }
  return b;
};

const typed = (): string => readFileSync(TYPED, 'latin1');

/** True when something accepts a TCP connection on host:port. */
function listening(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port });
    const done = (ok: boolean): void => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(2_000, () => done(false));
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
  });
}

/** The containers install their packages on start, so wait until both servers listen. */
async function serversReady(): Promise<void> {
  const deadline = Date.now() + 180_000;
  for (;;) {
    const ready =
      existsSync(TYPED) && (await listening(VNC_HOST, VNC_PORT)) && (await listening(SSH_HOST, 22));
    if (ready) return;
    if (Date.now() > deadline) throw new Error('The VNC and SSH servers did not start');
    await pause(1_000);
  }
}

interface Host {
  service: RemoteHostService;
  vnc: BridgeEvent[];
  ssh: HostEvent[];
  send(request: BridgeRequest, ports?: RemoteHostPort[]): void;
  waitVnc(predicate: (event: BridgeEvent) => boolean, what: string): Promise<BridgeEvent>;
}

/** RemoteHostService with the VNC bridge, as the remote-host process runs it. SSH host keys are accepted. */
function remoteHost(): Host {
  const vnc: BridgeEvent[] = [];
  const ssh: HostEvent[] = [];
  const service: RemoteHostService = new RemoteHostService(
    (event) => {
      if (event.type === 'vnc') {
        vnc.push(bridgeEventSchema.parse(event.event));
        return;
      }
      ssh.push(event);
      if (event.type === 'hostKey') {
        setImmediate(() =>
          service.handle({
            type: 'reply',
            requestId: event.requestId,
            reply: { kind: 'hostKey', accept: true },
          }),
        );
      }
    },
    undefined,
    createVncBridge,
  );
  cleanups.push(() => service.shutdown());
  return {
    service,
    vnc,
    ssh,
    send: (request, ports = []) => service.handle({ type: 'vnc', message: request }, ports),
    async waitVnc(predicate, what) {
      await until(() => vnc.some(predicate), what);
      return vnc.find(predicate)!;
    },
  };
}

let counter = 0;
const newSessionId = (): string => `acceptance-${++counter}`;

/** Opens a session, answers the password question, and waits for ready or closed. */
async function open(
  host: Host,
  password: string,
  route: BridgeRoute = { kind: 'direct' },
): Promise<{ sessionId: string; outcome: BridgeEvent }> {
  const sessionId = newSessionId();
  host.send({ op: 'open', sessionId, host: VNC_HOST, port: VNC_PORT, route });
  const ask = await host.waitVnc((e) => e.type === 'ask' && e.sessionId === sessionId, 'ask');
  if (ask.type !== 'ask') throw new Error('unreachable');
  host.send({ op: 'password', sessionId, requestId: ask.requestId, password });
  const outcome = await host.waitVnc(
    (e) =>
      e.sessionId === sessionId &&
      ((e.type === 'status' && e.state === 'ready') || e.type === 'closed'),
    'ready or closed',
  );
  return { sessionId, outcome };
}

/** Attaches a viewer, completes the handshake and checks that a framebuffer update arrives. */
async function attach(host: Host, sessionId: string): Promise<Viewer> {
  const viewer = new Viewer();
  host.send({ op: 'attach', sessionId }, [viewer.port]);
  const size = await viewer.handshake();
  expect(size).toEqual({ width: 1024, height: 768 });
  viewer.send(updateRequest());
  // FramebufferUpdate is message type 0.
  expect((await viewer.read(1))[0]).toBe(0);
  return viewer;
}

describe.skipIf(!ENABLED)('VNC viewer against TigerVNC and OpenSSH in Docker', () => {
  beforeAll(serversReady, 200_000);

  it('refuses a wrong password with auth-failed and asks only once', async () => {
    const host = remoteHost();
    const { sessionId, outcome } = await open(host, 'wrong-password');
    expect(outcome).toMatchObject({ type: 'closed', reason: 'auth-failed' });
    expect(host.vnc.filter((e) => e.type === 'ask' && e.sessionId === sessionId)).toHaveLength(1);
  });

  it('signs in directly, blocks keys while view-only and passes them with control on', async () => {
    const host = remoteHost();
    const { sessionId, outcome } = await open(host, VNC_PASSWORD);
    expect(outcome).toMatchObject({ type: 'status', state: 'ready', desktopName: 'acceptance' });
    expect(host.vnc).toContainEqual(expect.objectContaining({ type: 'passwordOk', sessionId }));
    const viewer = await attach(host, sessionId);

    const before = typed().length;
    viewer.send(keyPress('q'));
    viewer.send(keyPress('z'));
    await pause(1_500);
    expect(typed().slice(before)).toBe('');

    host.send({ op: 'options', sessionId, options: { viewOnly: false, clipboardToServer: false } });
    await pause(200);
    for (const char of 'vnc') viewer.send(keyPress(char));
    await until(() => typed().slice(before) === 'vnc', 'the typed keys on the server');
    host.send({ op: 'close', sessionId });
    await host.waitVnc((e) => e.type === 'closed' && e.sessionId === sessionId, 'closed');
  });

  it('signs in through an SSH tunnel to the VNC server', async () => {
    const host = remoteHost();
    const plan: ConnectPlan = {
      hops: [
        {
          label: `alice@${SSH_HOST}:22`,
          host: SSH_HOST,
          port: 22,
          username: 'alice',
          password: 'acceptance-ssh',
          identityFiles: [],
          canSave: false,
        },
      ],
      keepaliveIntervalMs: 0,
      cols: 80,
      rows: 24,
      forwards: [],
      shell: false,
    };
    host.service.handle({ type: 'connect', id: 'ssh-1', plan });
    await until(
      () => host.ssh.some((e) => e.type === 'status' && e.state === 'ready'),
      'the SSH connection',
    );
    const { sessionId, outcome } = await open(host, VNC_PASSWORD, {
      kind: 'ssh',
      connectionId: 'ssh-1',
    });
    expect(outcome).toMatchObject({ type: 'status', state: 'ready' });
    await attach(host, sessionId);

    // Ending the SSH connection ends the session through it.
    host.service.handle({ type: 'disconnect', id: 'ssh-1' });
    await host.waitVnc((e) => e.type === 'closed' && e.sessionId === sessionId, 'closed');
  });
});
