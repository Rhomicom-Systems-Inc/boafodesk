import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { connectTestSftp, type TestSftpClient } from '@kentedesk/ssh/test-support/sftp-client';
import { startTestServer } from '@kentedesk/ssh/test-support/ssh-server';
import { hashLocalFile, runQueueAcceptance } from './test-support/acceptance';
import { removeTree } from './test-support/ftp-server';
import { createEngineHarness } from './test-support/harness';
import { TcpProxy } from './test-support/tcp-proxy';

/**
 * M3 acceptance for SFTP: 500 files of mixed sizes up and down through a
 * proxy that cuts the network mid-file, checked by SHA-256 on both sides.
 * As in the app, the cut ends the SSH connection, the engine hears
 * connectionClosed, a new SSH connection with a new id is made, and a
 * queueRebind moves the unfinished jobs to it, where they resume.
 */

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setUp() {
  const sftpRoot = await mkdtemp(join(tmpdir(), 'kd-accept-sftp-'));
  const workDir = await mkdtemp(join(tmpdir(), 'kd-accept-local-'));
  const server = await startTestServer({ users: { alice: { password: 'pw' } }, sftpRoot });
  const proxy = await TcpProxy.start(server.port);
  // Slow enough that the cut lands while a large file is moving.
  proxy.limitRate(8 * 1024 * 1024);

  // The SSH connections of the remote-host process, by connection id.
  const clients = new Map<string, TestSftpClient>();
  const closed = new Map<string, Promise<void>>();
  const harness = createEngineHarness({
    openSftp: (id) => {
      const client = clients.get(id);
      return client ? client.open() : Promise.reject(new Error('Unknown SSH connection'));
    },
  });
  let count = 0;
  let current = '';
  const connect = async (): Promise<string> => {
    const client = await connectTestSftp({
      host: '127.0.0.1',
      port: proxy.port,
      username: 'alice',
      password: 'pw',
    });
    count += 1;
    const id = `ssh-${count}`;
    // A cut connection reports an error before it closes. That is expected here.
    client.client.on('error', () => undefined);
    clients.set(id, client);
    closed.set(
      id,
      new Promise((resolve) =>
        client.client.once('close', () => {
          clients.delete(id);
          harness.engine.connectionClosed(id);
          resolve();
        }),
      ),
    );
    current = id;
    return id;
  };
  await connect();

  cleanups.push(async () => {
    await harness.engine.shutdown();
    for (const client of clients.values()) client.end();
    await proxy.close();
    await server.close();
    await removeTree(sftpRoot);
    await removeTree(workDir);
  });

  /** What the transfer tab and main do after the connection dropped: reconnect, then rebind. */
  const reconnect = async (): Promise<void> => {
    const old = current;
    await closed.get(old);
    const fresh = await connect();
    harness.send({ type: 'queueRebind', from: old, to: fresh });
  };

  return { harness, proxy, sftpRoot, workDir, reconnect, current: () => current };
}

describe('M3 acceptance: SFTP queue', () => {
  it('moves 500 files up and down through a network cut, resuming on a new connection', async () => {
    const { harness, proxy, sftpRoot, workDir, reconnect, current } = await setUp();
    const result = await runQueueAcceptance({
      harness,
      connectionId: current,
      remoteDir: '/',
      // Hashed from the server's own folder, not through SFTP.
      remoteHash: (path) => hashLocalFile(join(sftpRoot, ...path.split('/').filter(Boolean))),
      cutNetwork: () => proxy.cut(),
      afterCut: reconnect,
      workDir,
    });
    expect(result.upload.cutMidFile).toBe(true);
    expect(result.download.cutMidFile).toBe(true);
    expect(result.upload.retried).toBeGreaterThan(0);
    expect(result.download.retried).toBeGreaterThan(0);
    expect(result.upload.ms).toBeLessThan(60_000);
    expect(result.download.ms).toBeLessThan(60_000);
    expect(harness.invalidEvents).toEqual([]);
    // Jobs that finished before a cut stay on their connection. The rest moved to the new one.
    const ends = (batchId: string): string[] => [
      ...new Set(harness.batch(batchId).map((job) => job.connectionId)),
    ];
    expect(ends('acceptance-up')).toContain('ssh-2');
    expect(['ssh-1', 'ssh-2']).toEqual(expect.arrayContaining(ends('acceptance-up')));
    expect(ends('acceptance-down')).toContain('ssh-3');
    expect(['ssh-2', 'ssh-3']).toEqual(expect.arrayContaining(ends('acceptance-down')));
    expect(JSON.stringify(harness.events)).not.toContain('"pw"');
  }, 150_000);
});
