import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createEngineHarness, type EngineHarness } from './test-support/harness';
import { removeTree, startTestFtpServer, type TestFtpServer } from './test-support/ftp-server';
import { MemoryServer } from './test-support/memory-fs';
import { listValueSchema, type FtpPlan } from './protocol';

const SSH = 'ssh-1';
const FTP = 'ftp-1';

let local: string;
let h: EngineHarness;
const cleanups: Array<() => Promise<void>> = [];

beforeEach(async () => {
  local = await mkdtemp(join(tmpdir(), 'kd-engine-'));
});

afterEach(async () => {
  await h.engine.shutdown();
  expect(h.invalidEvents).toEqual([]);
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  await removeTree(local);
});

describe('engine calls (SSH)', () => {
  let server: MemoryServer;

  beforeEach(() => {
    server = new MemoryServer();
    h = createEngineHarness({ openSftp: () => server.open() });
  });

  it('lists, stats, makes folders and renames', async () => {
    server.writeFile('/home/a.txt', 'alpha', 5000);
    server.writeFile('/home/bad\\name', 'x');
    const listing = listValueSchema.parse(await h.call(SSH, { op: 'list', path: '/home/../home' }));
    expect(listing.path).toBe('/home');
    expect(listing.entries.map((e) => e.name)).toEqual(['a.txt']);
    expect(await h.call(SSH, { op: 'stat', path: '/home/a.txt' })).toMatchObject({
      type: 'file',
      size: 5,
      mtimeMs: 5000,
    });
    expect(await h.call(SSH, { op: 'stat', path: '/nope' })).toBeNull();
    expect(await h.call(SSH, { op: 'realpath', path: '/home/./x/..' })).toBe('/home');
    expect(await h.call(SSH, { op: 'mkdir', path: '/home/new' })).toBeNull();
    expect(await h.call(SSH, { op: 'rename', from: '/home/a.txt', to: '/home/b.txt' })).toBeNull();
    expect(server.readFile('/home/b.txt')?.toString()).toBe('alpha');
    server.writeFile('/home/c.txt', 'gamma');
    await expect(
      h.call(SSH, { op: 'rename', from: '/home/b.txt', to: '/home/c.txt' }),
    ).rejects.toThrow(/already exists/);
    expect(server.readFile('/home/c.txt')?.toString()).toBe('gamma');
    await expect(h.call(SSH, { op: 'mkdir', path: '/home/new' })).rejects.toThrow(/Exists/);
  });

  it('deletes folders without following symlinked folders', async () => {
    server.writeFile('/keep/important.txt', 'keep me');
    server.writeFile('/gone/a.txt', 'a');
    server.writeFile('/gone/sub/b.txt', 'b');
    server.symlink('/gone/link', '/keep');
    server.writeFile('/single.txt', 's');
    expect(await h.call(SSH, { op: 'delete', paths: ['/gone', '/single.txt'] })).toBeNull();
    expect([...server.nodes.keys()].sort()).toEqual(['/', '/keep', '/keep/important.txt']);
    await expect(h.call(SSH, { op: 'delete', paths: ['/missing'] })).rejects.toThrow(
      /does not exist/,
    );
  });

  it('fetches through a temp file and puts files back', async () => {
    server.writeFile('/doc.md', '# Title', 7000);
    const target = join(local, 'doc.md');
    await writeFile(target, 'old');
    expect(
      await h.call(SSH, { op: 'fetch', remotePath: '/doc.md', localPath: target }),
    ).toMatchObject({
      name: 'doc.md',
      size: 7,
      mtimeMs: 7000,
    });
    expect(await readFile(target, 'utf8')).toBe('# Title');
    expect(await readdir(local)).toEqual(['doc.md']);

    await writeFile(target, '# Changed title');
    expect(
      await h.call(SSH, { op: 'put', localPath: target, remotePath: '/doc.md' }),
    ).toMatchObject({
      size: 15,
    });
    expect(server.readFile('/doc.md')?.toString()).toBe('# Changed title');

    // A failed fetch leaves the target and no temp file behind.
    server.beforeChunk = () => {
      throw new Error('Lost');
    };
    await expect(
      h.call(SSH, { op: 'fetch', remotePath: '/doc.md', localPath: target }),
    ).rejects.toThrow('Lost');
    expect(await readdir(local)).toEqual(['doc.md']);
    expect(await readFile(target, 'utf8')).toBe('# Changed title');
  });

  it('reopens a broken browse session', async () => {
    server.writeFile('/a.txt', 'a');
    await h.call(SSH, { op: 'stat', path: '/a.txt' });
    server.breakAll();
    expect(await h.call(SSH, { op: 'stat', path: '/a.txt' })).toMatchObject({ size: 1 });
    expect(server.opened).toBe(2);
  });

  it('closes sessions when the SSH connection closes', async () => {
    await h.call(SSH, { op: 'realpath', path: '/' });
    expect(server.sessions.size).toBe(1);
    h.engine.connectionClosed(SSH);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(server.sessions.size).toBe(0);
  });

  it('shuts down within 2 seconds with transfers stuck', async () => {
    server.writeFile('/big.bin', Buffer.alloc(100_000));
    server.beforeChunk = () => new Promise(() => undefined);
    h.send({
      type: 'queueAdd',
      batchId: 'b1',
      connectionId: SSH,
      server: 's',
      direction: 'download',
      sources: ['/big.bin'],
      targetDir: local,
    });
    await h.waitFor(() => h.batch('b1')[0]?.state === 'running', 5000);
    const started = Date.now();
    await h.engine.shutdown();
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

describe('engine FTP connections', { timeout: 20_000 }, () => {
  let ftp: TestFtpServer;

  async function startFtp(security: 'none' | 'explicit' | 'implicit'): Promise<FtpPlan> {
    const root = await mkdtemp(join(tmpdir(), 'kd-engine-ftp-'));
    ftp = await startTestFtpServer({ root, security });
    cleanups.push(async () => {
      await ftp.close();
      await removeTree(root);
    });
    return {
      host: ftp.host,
      port: ftp.port,
      security,
      username: 'alice',
      password: 'secret',
      server: `alice@${ftp.host}:${ftp.port}`,
      maxConnections: 2,
    };
  }

  function closedEvent() {
    return h.events.find((e) => e.type === 'ftpClosed');
  }

  it('reports each step, asks about the certificate before logging in, then transfers', async () => {
    h = createEngineHarness();
    const plan = await startFtp('explicit');
    await writeFile(join(local, 'up.txt'), 'upload me');
    h.send({ type: 'ftpConnect', connectionId: FTP, plan });
    await h.waitFor(
      () => h.events.some((e) => e.type === 'ftpStatus' && e.state === 'ready'),
      10_000,
    );
    const steps = h.events.map((e) => (e.type === 'ftpStatus' ? e.state : e.type));
    expect(steps).toEqual(['connecting', 'certificate', 'authenticating', 'ready']);
    const certificate = h.events.find((e) => e.type === 'certificate');
    expect(certificate?.type === 'certificate' && certificate.certificate.fingerprint).toBe(
      ftp.certificate?.fingerprint,
    );

    h.send({
      type: 'queueAdd',
      batchId: 'b1',
      connectionId: FTP,
      server: 'ignored',
      direction: 'upload',
      sources: [join(local, 'up.txt')],
      targetDir: '/',
    });
    await h.waitFor(() => h.batch('b1')[0]?.state === 'done', 10_000);
    expect(h.batch('b1')[0]?.server).toBe(plan.server);
    expect(await readFile(ftp.diskPath('/up.txt'), 'utf8')).toBe('upload me');
    // Pool sessions present the accepted certificate, so no second prompt.
    expect(h.events.filter((e) => e.type === 'certificate')).toHaveLength(1);
    expect(ftp.connectionCount).toBe(2);

    h.send({ type: 'ftpDisconnect', connectionId: FTP });
    expect(closedEvent()).toEqual({ type: 'ftpClosed', connectionId: FTP, reason: 'closed' });
    await expect(h.call(FTP, { op: 'realpath', path: '/' })).rejects.toThrow('Connection closed');
  });

  it('sends no user name when the certificate is refused', async () => {
    h = createEngineHarness({ acceptCertificates: false });
    const plan = await startFtp('implicit');
    h.send({ type: 'ftpConnect', connectionId: FTP, plan });
    await h.waitFor(() => !!closedEvent(), 10_000);
    expect(closedEvent()).toMatchObject({ reason: 'certificate' });
    expect(ftp.commands.some((c) => c.startsWith('USER'))).toBe(false);
  });

  it('reports a refused login as auth without the password', async () => {
    h = createEngineHarness();
    const plan = await startFtp('none');
    h.send({ type: 'ftpConnect', connectionId: FTP, plan: { ...plan, password: 'wrong-pass' } });
    await h.waitFor(() => !!closedEvent(), 10_000);
    expect(closedEvent()).toMatchObject({ reason: 'auth' });
    expect(JSON.stringify(h.events)).not.toContain('wrong-pass');
  });

  it('reports an unreachable server as network', async () => {
    h = createEngineHarness();
    const plan = await startFtp('none');
    await ftp.close();
    h.send({ type: 'ftpConnect', connectionId: FTP, plan });
    await h.waitFor(() => !!closedEvent(), 10_000);
    expect(closedEvent()).toMatchObject({ reason: 'network' });
  });

  it('cancels the jobs of a disconnected FTP connection', async () => {
    h = createEngineHarness();
    const plan = await startFtp('none');
    h.send({ type: 'ftpConnect', connectionId: FTP, plan: { ...plan, maxConnections: 1 } });
    await h.waitFor(
      () => h.events.some((e) => e.type === 'ftpStatus' && e.state === 'ready'),
      10_000,
    );
    const big = Buffer.alloc(4 * 1024 * 1024, 7);
    for (let i = 0; i < 10; i += 1) await writeFile(join(local, `${i}.bin`), big);
    h.send({
      type: 'queueAdd',
      batchId: 'b1',
      connectionId: FTP,
      server: 's',
      direction: 'upload',
      sources: [local],
      targetDir: '/',
    });
    await h.waitFor(() => h.batch('b1').some((j) => j.state === 'running'), 10_000);
    h.send({ type: 'ftpDisconnect', connectionId: FTP });
    const active = (): boolean =>
      h.batch('b1').some((j) => j.state === 'queued' || j.state === 'running');
    await h.waitFor(() => !active(), 10_000);
    // Folder expansion stopped too, so no new jobs show up later.
    const count = h.batch('b1').length;
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(h.batch('b1')).toHaveLength(count);
    const states = h.batch('b1').map((j) => j.state);
    expect(states).toContain('cancelled');
    expect(h.batch('b1').filter((j) => j.state !== 'cancelled' && j.state !== 'done')).toEqual([]);
  });
});
