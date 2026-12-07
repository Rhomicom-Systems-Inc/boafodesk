import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, connect as netConnect, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { connectTestSftp, type TestSftpClient } from '../main/test-support/sftp-client';
import { startTestServer, type TestServer } from '../main/test-support/ssh-server';
import type { SftpFs } from './sftp-fs';

let root: string;
let server: TestServer;
let session: TestSftpClient;
const cleanups: (() => unknown)[] = [];

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'kd-sftp-fs-'));
  server = await startTestServer({ users: { alice: { password: 'pw' } }, sftpRoot: root });
  session = await connectTestSftp({
    host: '127.0.0.1',
    port: server.port,
    username: 'alice',
    password: 'pw',
  });
});

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
  session.end();
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

async function collect(iterable: AsyncIterable<Uint8Array>): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const chunk of iterable) parts.push(Buffer.from(chunk));
  return Buffer.concat(parts);
}

async function* chunks(data: Buffer, size = 10_000): AsyncIterable<Uint8Array> {
  for (let start = 0; start < data.length; start += size) {
    yield data.subarray(start, start + size);
  }
}

function waitFor(check: () => boolean, timeoutMs = 5_000): Promise<void> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = (): void => {
      if (check()) return resolve();
      if (Date.now() - started > timeoutMs) return reject(new Error('Timed out'));
      setTimeout(tick, 10);
    };
    tick();
  });
}

describe('SftpFs', () => {
  let fs: SftpFs;
  beforeEach(async () => {
    fs = await session.open();
  });

  it('reads a file from an offset, across many pipelined requests', async () => {
    const data = randomBytes(700_000);
    writeFileSync(join(root, 'big.bin'), data);
    const all = await collect(fs.read('/big.bin', 0, new AbortController().signal));
    expect(all.equals(data)).toBe(true);
    const tail = await collect(fs.read('/big.bin', 123_457, new AbortController().signal));
    expect(tail.equals(data.subarray(123_457))).toBe(true);
    const none = await collect(fs.read('/big.bin', data.length, new AbortController().signal));
    expect(none.length).toBe(0);
  });

  it('writes from offset 0 creating or truncating, and from a larger offset keeping the head', async () => {
    const first = randomBytes(150_000);
    await fs.write('/new.bin', chunks(first), 0, new AbortController().signal);
    expect(readFileSync(join(root, 'new.bin')).equals(first)).toBe(true);

    const shorter = randomBytes(5_000);
    await fs.write('/new.bin', chunks(shorter), 0, new AbortController().signal);
    expect(readFileSync(join(root, 'new.bin')).equals(shorter)).toBe(true);

    const original = randomBytes(100_000);
    writeFileSync(join(root, 'resume.bin'), original);
    const rest = randomBytes(10_000);
    await fs.write('/resume.bin', chunks(rest, 3_000), 30_000, new AbortController().signal);
    const result = readFileSync(join(root, 'resume.bin'));
    expect(result.length).toBe(40_000);
    expect(result.subarray(0, 30_000).equals(original.subarray(0, 30_000))).toBe(true);
    expect(result.subarray(30_000).equals(rest)).toBe(true);
  });

  it('stops a read promptly on abort and stays usable', async () => {
    writeFileSync(join(root, 'big.bin'), randomBytes(2_000_000));
    const controller = new AbortController();
    const iterator = fs.read('/big.bin', 0, controller.signal)[Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(first.done).toBe(false);
    controller.abort();
    await expect(iterator.next()).rejects.toMatchObject({ name: 'AbortError' });
    expect(fs.closed).toBe(false);
    expect(await fs.stat('/big.bin')).toMatchObject({ name: 'big.bin', type: 'file' });
  });

  it('stops a write promptly on abort, even while waiting for data', async () => {
    const controller = new AbortController();
    let sent = 0;
    async function* slow(): AsyncIterable<Uint8Array> {
      yield randomBytes(50_000);
      sent += 1;
      await new Promise(() => undefined);
    }
    const writing = fs.write('/partial.bin', slow(), 0, controller.signal);
    await waitFor(() => sent === 1);
    const started = Date.now();
    controller.abort();
    await expect(writing).rejects.toMatchObject({ name: 'AbortError' });
    expect(Date.now() - started).toBeLessThan(500);
    expect(fs.closed).toBe(false);
    expect(await fs.realpath('.')).toBe('/');
  });

  it('rejects at once when the signal is already aborted', async () => {
    writeFileSync(join(root, 'a.txt'), 'abc');
    const controller = new AbortController();
    controller.abort();
    await expect(collect(fs.read('/a.txt', 0, controller.signal))).rejects.toMatchObject({
      name: 'AbortError',
    });
    await expect(
      fs.write('/b.txt', chunks(Buffer.from('x')), 0, controller.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('stats, lists, renames and removes', async () => {
    expect(await fs.stat('/missing')).toBeNull();
    await fs.mkdir('/dir');
    writeFileSync(join(root, 'dir', 'f.txt'), 'hello');
    expect(await fs.stat('/dir')).toMatchObject({ name: 'dir', type: 'directory' });
    expect(await fs.stat('/dir/f.txt')).toMatchObject({ name: 'f.txt', type: 'file', size: 5 });
    const entries = await fs.list('/dir');
    expect(entries.map((entry) => entry.name)).toEqual(['f.txt']);
    await fs.rename('/dir/f.txt', '/dir/g.txt');
    expect(await fs.stat('/dir/f.txt')).toBeNull();
    await expect(fs.removeDir('/dir')).rejects.toThrow();
    await fs.removeFile('/dir/g.txt');
    await fs.removeDir('/dir');
    expect(await fs.stat('/dir')).toBeNull();
    expect(await fs.realpath('.')).toBe('/');
  });

  it('close ends the channel only, and closed turns true when the connection ends', async () => {
    await fs.close();
    expect(fs.closed).toBe(true);
    await expect(fs.stat('/')).rejects.toThrow(/closed/);
    await fs.close();
    const other = await session.open();
    expect(await other.stat('/')).toMatchObject({ type: 'directory' });
    session.end();
    await waitFor(() => other.closed);
  });
});

/** Forwards TCP to the test server and can cut every connection, like a network failure. */
async function tcpProxy(target: number): Promise<{ port: number; cut(): void }> {
  const sockets = new Set<Socket>();
  const proxy = createServer((inbound) => {
    const outbound = netConnect(target, '127.0.0.1');
    sockets.add(inbound).add(outbound);
    inbound.pipe(outbound).pipe(inbound);
    const drop = (): void => {
      inbound.destroy();
      outbound.destroy();
    };
    inbound.on('error', drop).on('close', drop);
    outbound.on('error', drop).on('close', drop);
  });
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        for (const socket of sockets) socket.destroy();
        proxy.close(() => resolve());
      }),
  );
  return {
    port: (proxy.address() as AddressInfo).port,
    cut: () => {
      for (const socket of sockets) socket.destroy();
      sockets.clear();
    },
  };
}

describe('SftpFs through a TCP proxy', () => {
  it('fails a running read and reports closed when the network is cut, then resumes on a new connection', async () => {
    const data = randomBytes(3_000_000);
    mkdirSync(join(root, 'in'));
    writeFileSync(join(root, 'in', 'big.bin'), data);
    const proxy = await tcpProxy(server.port);
    const viaProxy = await connectTestSftp({
      host: '127.0.0.1',
      port: proxy.port,
      username: 'alice',
      password: 'pw',
    });
    viaProxy.client.on('error', () => undefined);
    cleanups.push(() => viaProxy.end());
    const fs = await viaProxy.open();
    const received: Buffer[] = [];
    let failed: unknown = null;
    try {
      for await (const chunk of fs.read('/in/big.bin', 0, new AbortController().signal)) {
        received.push(Buffer.from(chunk));
        if (received.length === 3) proxy.cut();
      }
    } catch (error) {
      failed = error;
    }
    expect(failed).toBeInstanceOf(Error);
    await waitFor(() => fs.closed);

    const done = Buffer.concat(received);
    const again = await session.open();
    const rest = await collect(
      again.read('/in/big.bin', done.length, new AbortController().signal),
    );
    expect(Buffer.concat([done, rest]).equals(data)).toBe(true);
    expect(statSync(join(root, 'in', 'big.bin')).size).toBe(data.length);
  });
});
