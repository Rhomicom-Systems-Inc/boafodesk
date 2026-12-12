import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  RemoteHostExtension,
  RemoteHostExtensionContext,
  RemoteHostPort,
} from '@boafodesk/contracts';
import { startTestServer } from '../main/test-support/ssh-server';
import type { ConnectPlan, HostEvent } from './protocol';
import { EXTENSION_SHUTDOWN_MS, RemoteHostService } from './service';

const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  while (cleanups.length > 0) await cleanups.pop()?.();
});

interface FakeExtension extends RemoteHostExtension {
  readonly messages: unknown[];
  readonly ports: (readonly RemoteHostPort[])[];
  readonly closed: string[];
  context: RemoteHostExtensionContext | null;
  shutdownCalls: number;
  finishShutdown: () => void;
}

function fakeExtension(): {
  create: (c: RemoteHostExtensionContext) => FakeExtension;
  ext: FakeExtension;
} {
  let finish: () => void = () => undefined;
  const ext: FakeExtension = {
    messages: [],
    ports: [],
    closed: [],
    context: null,
    shutdownCalls: 0,
    finishShutdown: () => finish(),
    handle(message, ports) {
      ext.messages.push(message);
      ext.ports.push(ports);
    },
    connectionClosed(id) {
      ext.closed.push(id);
    },
    shutdown() {
      ext.shutdownCalls += 1;
      return new Promise<void>((resolve) => {
        finish = resolve;
      });
    },
  };
  return {
    ext,
    create: (context) => {
      ext.context = context;
      return ext;
    },
  };
}

/** Runs a service whose questions are answered: host keys accepted, nothing else asked. */
function service(
  createExtension?: (c: RemoteHostExtensionContext) => RemoteHostExtension,
  createVncExtension?: (c: RemoteHostExtensionContext) => RemoteHostExtension,
) {
  const events: HostEvent[] = [];
  const emit = (event: HostEvent): void => {
    events.push(event);
    if (event.type === 'hostKey') {
      setImmediate(() =>
        svc.handle({
          type: 'reply',
          requestId: event.requestId,
          reply: { kind: 'hostKey', accept: true },
        }),
      );
    }
  };
  const svc = new RemoteHostService(emit, createExtension, createVncExtension);
  return { svc, events };
}

function waitForEvent(events: HostEvent[], match: (e: HostEvent) => boolean): Promise<HostEvent> {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const tick = (): void => {
      const found = events.find(match);
      if (found) return resolve(found);
      if (Date.now() - started > 5_000) return reject(new Error('Timed out'));
      setTimeout(tick, 5);
    };
    tick();
  });
}

function plan(port: number, shell: boolean): ConnectPlan {
  return {
    hops: [
      {
        label: `alice@127.0.0.1:${port}`,
        host: '127.0.0.1',
        port,
        username: 'alice',
        password: 'pw',
        identityFiles: [],
        canSave: false,
      },
    ],
    keepaliveIntervalMs: 0,
    cols: 80,
    rows: 24,
    forwards: [],
    shell,
  };
}

describe('RemoteHostService extension hook', () => {
  it('ignores transfer messages when there is no extension', () => {
    const { svc, events } = service();
    expect(() => svc.handle({ type: 'transfer', message: { any: 1 } })).not.toThrow();
    expect(events).toEqual([]);
  });

  it('creates the extension on the first transfer message and routes messages both ways', () => {
    const { create, ext } = fakeExtension();
    const factory = vi.fn(create);
    const { svc, events } = service(factory);
    expect(factory).not.toHaveBeenCalled();
    svc.handle({ type: 'transfer', message: { op: 'one' } });
    svc.handle({ type: 'transfer', message: { op: 'two' } });
    expect(factory).toHaveBeenCalledTimes(1);
    expect(ext.messages).toEqual([{ op: 'one' }, { op: 'two' }]);
    ext.context?.emit({ kind: 'queue', jobs: [] });
    expect(events).toEqual([{ type: 'transfer', event: { kind: 'queue', jobs: [] } }]);
  });

  it('opens new SFTP channels on a ready connection and reports closed connections', async () => {
    const root = mkdtempSync(join(tmpdir(), 'kd-ext-'));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    writeFileSync(join(root, 'hello.txt'), 'hello');
    const server = await startTestServer({ users: { alice: { password: 'pw' } }, sftpRoot: root });
    cleanups.push(() => server.close());
    const { create, ext } = fakeExtension();
    const { svc, events } = service(create);
    svc.handle({ type: 'transfer', message: 'start' });
    const context = ext.context;
    if (!context) throw new Error('No context');

    await expect(context.openSftp('nope')).rejects.toThrow(/Unknown SSH connection/);
    svc.handle({ type: 'connect', id: 'c1', plan: plan(server.port, false) });
    await waitForEvent(events, (e) => e.type === 'status' && e.state === 'ready');

    const first = await context.openSftp('c1');
    const second = await context.openSftp('c1');
    expect(server.sftpChannels()).toBe(2);
    expect(await first.stat('/hello.txt')).toMatchObject({ size: 5 });
    await first.close();
    expect(await second.stat('/hello.txt')).toMatchObject({ size: 5 });

    svc.handle({ type: 'disconnect', id: 'c1' });
    await waitForEvent(events, (e) => e.type === 'closed' && e.id === 'c1');
    expect(ext.closed).toEqual(['c1']);
    expect(second.closed).toBe(true);
    await expect(context.openSftp('c1')).rejects.toThrow(/Unknown SSH connection/);
  });

  it('routes vnc messages and their ports to the VNC extension only', () => {
    const transfer = fakeExtension();
    const vnc = fakeExtension();
    const { svc, events } = service(transfer.create, vnc.create);
    const port = { close: vi.fn() } as unknown as RemoteHostPort;
    svc.handle({ type: 'vnc', message: { op: 'attach' } }, [port]);
    expect(vnc.ext.messages).toEqual([{ op: 'attach' }]);
    expect(vnc.ext.ports).toEqual([[port]]);
    expect(transfer.ext.context).toBeNull();
    vnc.ext.context?.emit({ type: 'closed' });
    expect(events).toEqual([{ type: 'vnc', event: { type: 'closed' } }]);
  });

  it('opens a tunnel through a ready connection and tells every extension it closed', async () => {
    const echo = createServer((socket) => socket.pipe(socket));
    await new Promise<void>((resolve) => echo.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise((resolve) => echo.close(resolve)));
    const echoPort = (echo.address() as AddressInfo).port;
    const server = await startTestServer({ users: { alice: { password: 'pw' } } });
    cleanups.push(() => server.close());
    const transfer = fakeExtension();
    const vnc = fakeExtension();
    const { svc, events } = service(transfer.create, vnc.create);
    svc.handle({ type: 'transfer', message: 'start' });
    svc.handle({ type: 'vnc', message: 'start' });
    const context = vnc.ext.context;
    if (!context) throw new Error('No context');

    await expect(context.openTunnel('nope', '127.0.0.1', echoPort)).rejects.toThrow(
      /Unknown SSH connection/,
    );
    svc.handle({ type: 'connect', id: 'c1', plan: plan(server.port, false) });
    await waitForEvent(events, (e) => e.type === 'status' && e.state === 'ready');

    const stream = await context.openTunnel('c1', '127.0.0.1', echoPort);
    const reply = new Promise<string>((resolve) =>
      stream.on('data', (chunk) => resolve(Buffer.from(chunk).toString())),
    );
    stream.write(Buffer.from('ping'));
    expect(await reply).toBe('ping');
    stream.destroy();

    svc.handle({ type: 'disconnect', id: 'c1' });
    await waitForEvent(events, (e) => e.type === 'closed' && e.id === 'c1');
    expect(transfer.ext.closed).toEqual(['c1']);
    expect(vnc.ext.closed).toEqual(['c1']);
  });

  it('shutdown waits for the extension to stop', async () => {
    const { create, ext } = fakeExtension();
    const { svc } = service(create);
    svc.handle({ type: 'transfer', message: 'start' });
    let finished = false;
    const stopping = svc.shutdown().then(() => {
      finished = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(ext.shutdownCalls).toBe(1);
    expect(finished).toBe(false);
    ext.finishShutdown();
    await stopping;
    expect(finished).toBe(true);
  });

  it('shutdown gives up on an extension that never stops', async () => {
    vi.useFakeTimers();
    const { create } = fakeExtension();
    const { svc } = service(create);
    svc.handle({ type: 'transfer', message: 'start' });
    let finished = false;
    const stopping = svc.shutdown().then(() => {
      finished = true;
    });
    await vi.advanceTimersByTimeAsync(EXTENSION_SHUTDOWN_MS - 10);
    expect(finished).toBe(false);
    await vi.advanceTimersByTimeAsync(20);
    await stopping;
    expect(finished).toBe(true);
  });
});
