import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TransferJob } from '@boafodesk/contracts';
import { createEngineHarness, type EngineHarness } from './test-support/harness';
import { removeTree } from './test-support/ftp-server';
import { MemoryServer, type ChunkInfo } from './test-support/memory-fs';
import { QUEUE_EVENT_INTERVAL_MS, retryDelay } from './queue';
import { PART_SUFFIX, UPLOAD_RESUME_MARGIN } from './transfer';
import { isSafeName } from './safe-name';

const SSH = 'ssh-1';

let local: string;
let server: MemoryServer;
let h: EngineHarness;

function bytes(n: number, seed = 1): Buffer {
  const data = Buffer.alloc(n);
  for (let i = 0; i < n; i += 1) data[i] = (i * 31 + seed) & 0xff;
  return data;
}

/** A gate that holds chunks of one path until released. */
function gate(match: (info: ChunkInfo) => boolean) {
  let open: () => void = () => undefined;
  let blocked = new Promise<void>((resolve) => (open = resolve));
  const state = { hits: 0, waiting: false };
  server.beforeChunk = async (info) => {
    if (!match(info)) return;
    state.hits += 1;
    state.waiting = true;
    await blocked;
    state.waiting = false;
  };
  return {
    state,
    release() {
      open();
      blocked = Promise.resolve();
    },
  };
}

function job(batchId: string, index = 0): TransferJob {
  const found = h.batch(batchId)[index];
  if (!found) throw new Error(`No job ${index} in ${batchId}`);
  return found;
}

const settled = (j: TransferJob | undefined): boolean =>
  !!j && (j.state === 'done' || j.state === 'error' || j.state === 'cancelled');

function allSettled(batchId: string, count: number): () => boolean {
  return () => {
    const jobs = h.batch(batchId);
    return jobs.length === count && jobs.every(settled);
  };
}

beforeEach(async () => {
  local = await mkdtemp(join(tmpdir(), 'kd-queue-'));
  server = new MemoryServer();
  h = createEngineHarness({ openSftp: () => server.open() });
  h.send({ type: 'configure', maxConnectionsPerServer: 2, retries: 0 });
});

afterEach(async () => {
  vi.useRealTimers();
  await h.engine.shutdown();
  expect(h.invalidEvents).toEqual([]);
  await removeTree(local);
});

describe('queue: downloads', () => {
  it('expands folders into one job per file and writes them in place', async () => {
    server.writeFile('/site/a.txt', 'alpha');
    server.writeFile('/site/sub/b.bin', bytes(100_000));
    server.writeFile('/site/sub/deeper/c.txt', '');
    server.mkdirp('/site/empty');
    h.send({
      type: 'queueAdd',
      batchId: 'b1',
      connectionId: SSH,
      server: 'alice@host:22',
      direction: 'download',
      sources: ['/site'],
      targetDir: local,
    });
    await h.waitFor(allSettled('b1', 3), 10_000, 'downloads');
    expect(h.batch('b1').map((j) => [j.state, j.server, j.attempts])).toEqual([
      ['done', 'alice@host:22', 1],
      ['done', 'alice@host:22', 1],
      ['done', 'alice@host:22', 1],
    ]);
    expect(await readFile(join(local, 'site', 'a.txt'), 'utf8')).toBe('alpha');
    expect((await readFile(join(local, 'site', 'sub', 'b.bin'))).equals(bytes(100_000))).toBe(true);
    expect(await readFile(join(local, 'site', 'sub', 'deeper', 'c.txt'), 'utf8')).toBe('');
    expect((await stat(join(local, 'site', 'empty'))).isDirectory()).toBe(true);
    expect(existsSync(join(local, 'site', 'a.txt') + PART_SUFFIX)).toBe(false);
  });

  it('turns unusable remote names into failed jobs and writes nothing for them', async () => {
    server.writeFile('/site/ok.txt', 'fine');
    server.writeFile('/site/bad\\name', 'evil');
    h.send({
      type: 'queueAdd',
      batchId: 'b1',
      connectionId: SSH,
      server: 's',
      direction: 'download',
      sources: ['/site', '/..'],
      targetDir: local,
    });
    await h.waitFor(allSettled('b1', 3), 10_000, 'downloads');
    const states = h.batch('b1').map((j) => [j.remotePath, j.state, j.error ?? null]);
    expect(states).toContainEqual(['/site/ok.txt', 'done', null]);
    expect(states).toContainEqual([
      '/site/bad\\name',
      'error',
      'The server sent an unusable file name',
    ]);
    expect(states).toContainEqual(['/..', 'error', 'The server sent an unusable file name']);
    expect(existsSync(join(local, 'site', 'bad\\name'))).toBe(false);
    // Retrying does not help an unusable name.
    h.send({ type: 'queueControl', action: 'retry' });
    await h.waitFor(() => h.batch('b1').filter((j) => j.attempts === 2).length === 2, 5000);
    await h.waitFor(allSettled('b1', 3), 5000);
    expect(h.batch('b1').filter((j) => j.state === 'error')).toHaveLength(2);
  });

  it('runs at most the pool limit in parallel, first in first out', async () => {
    h.send({ type: 'configure', maxConnectionsPerServer: 3, retries: 0 });
    for (let i = 0; i < 9; i += 1) server.writeFile(`/f/${i}.bin`, bytes(64 * 1024, i));
    let active = 0;
    let peak = 0;
    const order: string[] = [];
    server.beforeChunk = async (info) => {
      if (info.position !== 0) return;
      order.push(info.path);
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 20));
      active -= 1;
    };
    h.send({
      type: 'queueAdd',
      batchId: 'b1',
      connectionId: SSH,
      server: 's',
      direction: 'download',
      sources: ['/f'],
      targetDir: local,
    });
    await h.waitFor(allSettled('b1', 9), 10_000);
    expect(peak).toBe(3);
    expect(order.slice(0, 3).sort()).toEqual(['/f/0.bin', '/f/1.bin', '/f/2.bin']);
    // Transfers used pool sessions plus one browse session, never more.
    expect(server.opened).toBeLessThanOrEqual(4);
  });

  it('pauses and resumes from the partial file', async () => {
    server.writeFile('/big.bin', bytes(200_000));
    const g = gate((info) => info.op === 'read' && info.position >= 64 * 1024);
    h.send({
      type: 'queueAdd',
      batchId: 'b1',
      connectionId: SSH,
      server: 's',
      direction: 'download',
      sources: ['/big.bin'],
      targetDir: local,
    });
    await h.waitFor(() => g.state.waiting, 5000, 'gate');
    await h.waitFor(() => h.batch('b1')[0]?.bytesDone === 64 * 1024, 5000, 'progress');
    h.send({ type: 'queueControl', action: 'pause', jobIds: [job('b1').jobId] });
    g.release();
    await h.waitFor(() => job('b1').state === 'paused', 5000);
    expect(job('b1').bytesDone).toBe(64 * 1024);
    expect((await stat(join(local, 'big.bin') + PART_SUFFIX)).size).toBe(64 * 1024);
    h.send({ type: 'queueControl', action: 'resume' });
    await h.waitFor(() => job('b1').state === 'done', 5000);
    expect(server.reads.map((r) => r.offset)).toEqual([0, 64 * 1024]);
    expect((await readFile(join(local, 'big.bin'))).equals(bytes(200_000))).toBe(true);
    expect(existsSync(join(local, 'big.bin') + PART_SUFFIX)).toBe(false);
  });

  it('restarts from zero when the remote file changed since the first attempt', async () => {
    server.writeFile('/big.bin', bytes(100_000), 1000);
    const g = gate((info) => info.op === 'read' && info.position >= 32 * 1024);
    h.send({
      type: 'queueAdd',
      batchId: 'b1',
      connectionId: SSH,
      server: 's',
      direction: 'download',
      sources: ['/big.bin'],
      targetDir: local,
    });
    await h.waitFor(() => g.state.waiting, 5000);
    h.send({ type: 'queueControl', action: 'cancel' });
    g.release();
    await h.waitFor(() => job('b1').state === 'cancelled', 5000);
    server.beforeChunk = null;
    server.writeFile('/big.bin', bytes(100_000, 9), 2000);
    h.send({ type: 'queueControl', action: 'retry' });
    await h.waitFor(() => job('b1').state === 'done', 5000);
    expect(server.reads.map((r) => r.offset)).toEqual([0, 0]);
    expect((await readFile(join(local, 'big.bin'))).equals(bytes(100_000, 9))).toBe(true);
  });

  it('overwrites an existing target', async () => {
    await writeFile(join(local, 'a.txt'), 'old content that is longer');
    server.writeFile('/a.txt', 'new');
    h.send({
      type: 'queueAdd',
      batchId: 'b1',
      connectionId: SSH,
      server: 's',
      direction: 'download',
      sources: ['/a.txt'],
      targetDir: local,
    });
    await h.waitFor(allSettled('b1', 1), 5000);
    expect(await readFile(join(local, 'a.txt'), 'utf8')).toBe('new');
  });
});

describe('queue: uploads', () => {
  it('walks local folders, skips symlinked folders, follows symlinked files', async () => {
    const src = join(local, 'src');
    await mkdir(join(src, 'inner'), { recursive: true });
    await writeFile(join(src, 'one.txt'), 'one');
    await writeFile(join(src, 'inner', 'two.txt'), 'two');
    await mkdir(join(local, 'elsewhere'));
    await writeFile(join(local, 'elsewhere', 'three.txt'), 'three');
    await symlink(join(local, 'elsewhere'), join(src, 'linked-dir'));
    await symlink(join(local, 'elsewhere', 'three.txt'), join(src, 'linked-file.txt'));
    server.mkdirp('/up');
    h.send({
      type: 'queueAdd',
      batchId: 'b1',
      connectionId: SSH,
      server: 's',
      direction: 'upload',
      sources: [src],
      targetDir: '/up',
    });
    await h.waitFor(allSettled('b1', 3), 5000);
    expect(h.batch('b1').every((j) => j.state === 'done')).toBe(true);
    expect(server.readFile('/up/src/one.txt')?.toString()).toBe('one');
    expect(server.readFile('/up/src/inner/two.txt')?.toString()).toBe('two');
    expect(server.readFile('/up/src/linked-file.txt')?.toString()).toBe('three');
    expect(server.nodes.has('/up/src/linked-dir')).toBe(false);
  });

  it('resumes a margin below the remote size when the local file is unchanged, else restarts', async () => {
    const file = join(local, 'big.bin');
    await writeFile(file, bytes(1_600_000));
    server.mkdirp('/up');
    const g = gate((info) => info.op === 'write' && info.position >= 1_200_000);
    const add = (batchId: string): void =>
      h.send({
        type: 'queueAdd',
        batchId,
        connectionId: SSH,
        server: 's',
        direction: 'upload',
        sources: [file],
        targetDir: '/up',
      });
    add('b1');
    await h.waitFor(() => g.state.waiting, 5000);
    h.send({ type: 'queueControl', action: 'pause' });
    g.release();
    await h.waitFor(() => job('b1').state === 'paused', 5000);
    const partial = server.readFile('/up/big.bin')?.length ?? 0;
    expect(partial).toBeGreaterThan(UPLOAD_RESUME_MARGIN);
    server.beforeChunk = null;
    h.send({ type: 'queueControl', action: 'resume' });
    await h.waitFor(() => job('b1').state === 'done', 5000);
    expect(server.writes.map((w) => w.offset)).toEqual([0, partial - UPLOAD_RESUME_MARGIN]);
    expect(server.readFile('/up/big.bin')?.equals(bytes(1_600_000))).toBe(true);

    // A changed local file starts over.
    const g2 = gate((info) => info.op === 'write' && info.position >= 64 * 1024);
    add('b2');
    await h.waitFor(() => g2.state.waiting, 5000);
    h.send({ type: 'queueControl', action: 'cancel', jobIds: [job('b2').jobId] });
    g2.release();
    await h.waitFor(() => job('b2').state === 'cancelled', 5000);
    server.beforeChunk = null;
    await writeFile(file, bytes(600_000, 5));
    await utimes(file, new Date(), new Date(Date.now() + 5000));
    h.send({ type: 'queueControl', action: 'retry', jobIds: [job('b2').jobId] });
    await h.waitFor(() => job('b2').state === 'done', 5000);
    expect(server.writes.slice(2).map((w) => w.offset)).toEqual([0, 0]);
    expect(server.readFile('/up/big.bin')?.equals(bytes(600_000, 5))).toBe(true);
  });

  it('fails when the server reports another size after the upload', async () => {
    await writeFile(join(local, 'a.bin'), bytes(40_000));
    server.mkdirp('/up');
    server.beforeChunk = (info) => {
      const node = server.nodes.get(info.path);
      if (info.op === 'write' && node) node.data = Buffer.concat([node.data, Buffer.from('x')]);
    };
    h.send({
      type: 'queueAdd',
      batchId: 'b1',
      connectionId: SSH,
      server: 's',
      direction: 'upload',
      sources: [join(local, 'a.bin')],
      targetDir: '/up',
    });
    await h.waitFor(allSettled('b1', 1), 5000);
    expect(job('b1')).toMatchObject({ state: 'error', error: expect.stringMatching(/server has/) });
  });

  it('reports a missing local source as a failed job', async () => {
    h.send({
      type: 'queueAdd',
      batchId: 'b1',
      connectionId: SSH,
      server: 's',
      direction: 'upload',
      sources: [join(local, 'nope.txt')],
      targetDir: '/',
    });
    await h.waitFor(allSettled('b1', 1), 5000);
    expect(job('b1').state).toBe('error');
  });
});

describe('queue: control', () => {
  async function queueStalled(count: number): Promise<ReturnType<typeof gate>> {
    for (let i = 0; i < count; i += 1) server.writeFile(`/f/${i}.bin`, bytes(40_000, i));
    const g = gate((info) => info.op === 'read' && info.position > 0);
    h.send({
      type: 'queueAdd',
      batchId: 'b1',
      connectionId: SSH,
      server: 's',
      direction: 'download',
      sources: ['/f'],
      targetDir: local,
    });
    await h.waitFor(() => h.batch('b1').length === count && g.state.hits >= 2, 5000);
    return g;
  }

  it('cancels running and queued jobs, retries them resuming, removes finished ones', async () => {
    const g = await queueStalled(4);
    h.send({ type: 'queueControl', action: 'cancel' });
    g.release();
    await h.waitFor(allSettled('b1', 4), 5000);
    expect(h.batch('b1').map((j) => j.state)).toEqual([
      'cancelled',
      'cancelled',
      'cancelled',
      'cancelled',
    ]);
    expect(h.batch('b1').map((j) => j.attempts)).toEqual([1, 1, 0, 0]);
    // The partial files of the two that ran stay for a retry.
    expect(existsSync(join(local, 'f', '0.bin') + PART_SUFFIX)).toBe(true);

    server.beforeChunk = null;
    const first = job('b1').jobId;
    h.send({ type: 'queueControl', action: 'retry', jobIds: [first] });
    await h.waitFor(() => h.jobs.get(first)?.state === 'done', 5000);
    expect(server.reads.filter((r) => r.path === '/f/0.bin').map((r) => r.offset)).toEqual([
      0,
      16 * 1024,
    ]);

    // remove drops done and cancelled jobs, and the partial file of a removed download.
    h.send({ type: 'queueControl', action: 'remove' });
    await h.waitFor(() => h.batch('b1').length === 0, 5000);
    await h
      .waitFor(() => !existsSync(join(local, 'f', '1.bin') + PART_SUFFIX), 2000)
      .catch(() => undefined);
    expect(existsSync(join(local, 'f', '1.bin') + PART_SUFFIX)).toBe(false);
  });

  it('pauses queued jobs and keeps their place', async () => {
    const g = await queueStalled(4);
    const ids = h.batch('b1').map((j) => j.jobId);
    h.send({ type: 'queueControl', action: 'pause', jobIds: [ids[2] as string] });
    await h.waitFor(() => h.jobs.get(ids[2] as string)?.state === 'paused', 5000);
    server.beforeChunk = null;
    g.release();
    await h.waitFor(
      () => [0, 1, 3].every((i) => h.jobs.get(ids[i] as string)?.state === 'done'),
      5000,
    );
    expect(h.jobs.get(ids[2] as string)?.state).toBe('paused');
    h.send({ type: 'queueControl', action: 'resume', jobIds: [ids[2] as string] });
    await h.waitFor(() => h.jobs.get(ids[2] as string)?.state === 'done', 5000);
  });

  it('fails the jobs of an SSH connection that closed', async () => {
    const g = await queueStalled(3);
    h.engine.connectionClosed(SSH);
    g.release();
    await h.waitFor(allSettled('b1', 3), 5000);
    expect(h.batch('b1').map((j) => [j.state, j.error])).toEqual([
      ['error', 'Connection closed'],
      ['error', 'Connection closed'],
      ['error', 'Connection closed'],
    ]);
  });

  it('keeps paused jobs paused when the SSH connection closes', async () => {
    const g = await queueStalled(3);
    const paused = job('b1', 2).jobId;
    h.send({ type: 'queueControl', action: 'pause', jobIds: [paused] });
    h.engine.connectionClosed(SSH);
    g.release();
    await h.waitFor(() => [0, 1].every((i) => job('b1', i).state === 'error'), 5000);
    expect(h.jobs.get(paused)?.state).toBe('paused');
  });

  it('moves unfinished jobs of a closed SSH connection to a new one, where they resume', async () => {
    server.writeFile('/done.bin', bytes(10));
    h.send({
      type: 'queueAdd',
      batchId: 'b0',
      connectionId: SSH,
      server: 's',
      direction: 'download',
      sources: ['/done.bin'],
      targetDir: local,
    });
    await h.waitFor(() => h.batch('b0')[0]?.state === 'done', 5000);
    const g = await queueStalled(5);
    const ids = h.batch('b1').map((j) => j.jobId);
    const id = (i: number): string => ids[i] as string;
    h.send({ type: 'queueControl', action: 'cancel', jobIds: [id(3)] });
    h.send({ type: 'queueControl', action: 'pause', jobIds: [id(4)] });
    h.engine.connectionClosed(SSH);
    // The file of job 1 changes while the connection is down, so it starts again from zero.
    server.writeFile('/f/1.bin', bytes(40_000, 77), 5_000);
    // Jobs 0 and 1 are still stopping: they move once they have stopped.
    h.send({ type: 'queueRebind', from: SSH, to: 'ssh-2' });
    server.beforeChunk = null;
    g.release();
    await h.waitFor(() => [0, 1, 2].every((i) => h.jobs.get(id(i))?.state === 'done'), 5000);
    expect([0, 1, 2].map((i) => h.jobs.get(id(i))?.connectionId)).toEqual([
      'ssh-2',
      'ssh-2',
      'ssh-2',
    ]);
    expect(h.jobs.get(id(0))?.attempts).toBe(2);
    expect(server.reads.filter((r) => r.path === '/f/0.bin').map((r) => r.offset)).toEqual([
      0,
      16 * 1024,
    ]);
    expect(server.reads.filter((r) => r.path === '/f/1.bin').map((r) => r.offset)).toEqual([0, 0]);
    expect((await readFile(join(local, 'f', '1.bin'))).equals(bytes(40_000, 77))).toBe(true);
    expect(h.jobs.get(id(3))).toMatchObject({ state: 'cancelled', connectionId: SSH });
    expect(h.jobs.get(id(4))).toMatchObject({ state: 'paused', connectionId: 'ssh-2' });
    expect(job('b0')).toMatchObject({ state: 'done', connectionId: SSH });

    // Again, or from a connection the queue does not know: nothing changes.
    const reads = server.reads.length;
    h.send({ type: 'queueRebind', from: SSH, to: 'ssh-2' });
    h.send({ type: 'queueRebind', from: 'ssh-unknown', to: 'ssh-2' });
    await new Promise((resolve) => setTimeout(resolve, QUEUE_EVENT_INTERVAL_MS * 2));
    expect(server.reads.length).toBe(reads);
    expect(h.jobs.get(id(3))).toMatchObject({ state: 'cancelled', connectionId: SSH });
    expect(h.jobs.get(id(4))?.state).toBe('paused');

    h.send({ type: 'queueControl', action: 'resume', jobIds: [id(4)] });
    await h.waitFor(() => h.jobs.get(id(4))?.state === 'done', 5000);
  });

  it('refuses a rebind from a connection that is still open', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const g = await queueStalled(3);
    h.send({ type: 'queueRebind', from: SSH, to: 'ssh-2' });
    expect(h.batch('b1').map((j) => j.connectionId)).toEqual([SSH, SSH, SSH]);
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
    g.release();
  });

  it('walks a folder again on the new connection when the old one closed mid-walk', async () => {
    await h.engine.shutdown();
    // The walk stops at /tree/b and never hears back, as on a connection that died.
    let stall = true;
    h = createEngineHarness({
      openSftp: async () => {
        const fs = await server.open();
        const list = fs.list.bind(fs);
        fs.list = (path) =>
          stall && path === '/tree/b' ? new Promise(() => undefined) : list(path);
        return fs;
      },
    });
    h.send({ type: 'configure', maxConnectionsPerServer: 2, retries: 0 });
    for (const name of ['a/1.bin', 'a/2.bin', 'b/3.bin', 'b/4.bin']) {
      server.writeFile(`/tree/${name}`, bytes(1000, name.length + name.charCodeAt(2)));
    }
    h.send({
      type: 'queueAdd',
      batchId: 't',
      connectionId: SSH,
      server: 's',
      direction: 'download',
      sources: ['/tree'],
      targetDir: local,
    });
    await h.waitFor(() => h.batch('t').length === 2 && h.batch('t').every(settled), 5000);
    h.engine.connectionClosed(SSH);
    stall = false;
    h.send({ type: 'queueRebind', from: SSH, to: 'ssh-2' });
    await h.waitFor(allSettled('t', 4), 5000);
    const jobs = h.batch('t');
    expect(jobs.map((j) => j.state)).toEqual(['done', 'done', 'done', 'done']);
    expect(new Set(jobs.map((j) => j.localPath)).size).toBe(4);
    expect(jobs.map((j) => j.connectionId)).toEqual([SSH, SSH, 'ssh-2', 'ssh-2']);
    for (const name of ['a/1.bin', 'a/2.bin', 'b/3.bin', 'b/4.bin']) {
      expect(await readFile(join(local, 'tree', name))).toEqual(
        bytes(1000, name.length + name.charCodeAt(2)),
      );
    }
    // A second rebind finds nothing left to walk or move.
    h.send({ type: 'queueRebind', from: SSH, to: 'ssh-2' });
    expect(h.batch('t')).toHaveLength(4);
  });

  it('answers a snapshot with every job', async () => {
    const g = await queueStalled(3);
    h.send({ type: 'queueSnapshot' });
    const last = h.events.at(-1);
    expect(last).toMatchObject({ type: 'queue', snapshot: true, removed: [] });
    expect(last?.type === 'queue' && last.jobs.length).toBe(3);
    g.release();
  });

  it('ignores malformed requests', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    h.engine.handle({ type: 'queueControl', action: 'explode' }, []);
    h.engine.handle('nonsense', []);
    expect(spy).toHaveBeenCalledTimes(2);
    spy.mockRestore();
  });
});

describe('queue: retries and events (fake timers)', () => {
  async function advance(ms: number): Promise<void> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      await vi.advanceTimersByTimeAsync(Math.min(10, end - Date.now()));
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  async function until(predicate: () => boolean, limitMs = 60_000): Promise<void> {
    const end = Date.now() + limitMs;
    // Local file writes are real I/O and do not follow the fake clock. On a busy
    // machine the fake limit can pass before they finish, so also allow real time.
    const realEnd = performance.now() + 3_000;
    while (!predicate()) {
      if (Date.now() > end && performance.now() > realEnd) {
        throw new Error('Condition not reached');
      }
      await advance(10);
    }
  }

  it('backs off 1 s, doubling, capped at 30 s', () => {
    expect([1, 2, 3, 4, 5, 6, 7].map(retryDelay)).toEqual([
      1000, 2000, 4000, 8000, 16_000, 30_000, 30_000,
    ]);
  });

  it('retries automatically with backoff, each attempt resuming', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    h.send({ type: 'configure', maxConnectionsPerServer: 1, retries: 3 });
    server.writeFile('/big.bin', bytes(100_000));
    let breaks = 0;
    server.beforeChunk = (info) => {
      // Lose the network twice mid-file. Reconnecting fails once in between.
      if (info.op === 'read' && info.position === 32 * 1024 && breaks < 2) {
        breaks += 1;
        server.breakAll();
        server.failOpens = breaks === 1 ? 1 : 0;
      }
    };
    h.send({
      type: 'queueAdd',
      batchId: 'b1',
      connectionId: SSH,
      server: 's',
      direction: 'download',
      sources: ['/big.bin'],
      targetDir: local,
    });
    await until(() => h.batch('b1')[0]?.attempts === 1 && h.batch('b1')[0]?.state === 'queued');
    // Job state reaches the harness through throttled events, so timings
    // below allow one event interval of slack.
    const slack = QUEUE_EVENT_INTERVAL_MS;
    const failedAt = Date.now();
    expect(job('b1').error).toBe('Session closed');
    // Attempt 2 waits 1 s and fails to connect. Attempt 3 waits 2 s.
    await until(() => job('b1').attempts === 2);
    expect(Date.now() - failedAt).toBeGreaterThanOrEqual(1000 - slack);
    await until(() => job('b1').attempts === 3);
    await until(() => job('b1').state === 'queued' && job('b1').attempts === 3);
    const third = Date.now();
    await until(() => job('b1').state === 'done');
    expect(Date.now() - third).toBeGreaterThanOrEqual(4000 - slack);
    expect(job('b1').attempts).toBe(4);
    expect(server.reads.map((r) => r.offset)).toEqual([0, 32 * 1024, 32 * 1024]);
    expect((await readFile(join(local, 'big.bin'))).equals(bytes(100_000))).toBe(true);
  });

  it('gives up after the configured retries', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    h.send({ type: 'configure', maxConnectionsPerServer: 1, retries: 2 });
    server.writeFile('/a.bin', bytes(10));
    h.send({
      type: 'queueAdd',
      batchId: 'b1',
      connectionId: SSH,
      server: 's',
      direction: 'download',
      sources: ['/a.bin'],
      targetDir: local,
    });
    await until(() => h.batch('b1').length === 1);
    server.failOpens = 100;
    server.breakAll();
    // The browse session already had the file. Transfers cannot connect.
    await until(() => settled(h.batch('b1')[0]));
    expect(job('b1')).toMatchObject({ state: 'error', attempts: 3, error: 'Connection refused' });
  });

  it('sends at most 4 queue events per second with only changed jobs', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    // A second engine whose events are timed as they are emitted.
    const times: number[] = [];
    const sizes: number[] = [];
    const timed = createEngineHarness({
      openSftp: () => server.open(),
      onEvent: (event) => {
        if (event.type !== 'queue') return;
        times.push(Date.now());
        sizes.push(event.jobs.length);
      },
    });
    for (let i = 0; i < 30; i += 1) server.writeFile(`/f/${i}.bin`, bytes(400_000, i));
    server.beforeChunk = () => new Promise((resolve) => setTimeout(resolve, 15));
    timed.send({
      type: 'queueAdd',
      batchId: 'b1',
      connectionId: SSH,
      server: 's',
      direction: 'download',
      sources: ['/f'],
      targetDir: local,
    });
    try {
      await until(() => timed.batch('b1').length === 30 && timed.batch('b1').every(settled));
    } finally {
      await timed.engine.shutdown();
    }
    expect(timed.invalidEvents).toEqual([]);
    expect(times.length).toBeGreaterThan(3);
    for (let i = 1; i < times.length; i += 1) {
      expect((times[i] as number) - (times[i - 1] as number)).toBeGreaterThanOrEqual(
        QUEUE_EVENT_INTERVAL_MS,
      );
    }
    // Only changed jobs travel: with 2 running at a time most events carry few jobs.
    expect(Math.min(...sizes.slice(2))).toBeLessThan(30);
    const running = timed.events
      .flatMap((e) => (e.type === 'queue' ? e.jobs : []))
      .filter((j) => j.state === 'running');
    expect(running.some((j) => j.rate > 0)).toBe(true);
  });
});

describe('isSafeName', () => {
  it('accepts plain names only', () => {
    expect(['a', 'a b', '.hidden', '..a'].every(isSafeName)).toBe(true);
    expect(['', '.', '..', 'a/b', 'a\\b', 'a\0b'].some(isSafeName)).toBe(false);
  });
});
