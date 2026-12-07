import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runQueueAcceptance } from './test-support/acceptance';
import { removeTree, startTestFtpServer, type TestFtpServer } from './test-support/ftp-server';
import { createEngineHarness, type EngineHarness } from './test-support/harness';
import { TcpProxy } from './test-support/tcp-proxy';

/**
 * M3 acceptance for FTP, FTPS explicit and FTPS implicit: 500 files of mixed
 * sizes up and down through a proxy that cuts the network mid-file, checked
 * by SHA-256 on both sides.
 */

const CONNECTION = 'ftp-acceptance';
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function setUp(security: 'none' | 'explicit' | 'implicit') {
  const root = await mkdtemp(join(tmpdir(), 'kd-accept-server-'));
  const workDir = await mkdtemp(join(tmpdir(), 'kd-accept-local-'));
  let proxy: TcpProxy | null = null;
  // Data connections go through the proxy as well, so a cut reaches them.
  const server: TestFtpServer = await startTestFtpServer({
    root,
    security,
    announcePort: (port) => {
      if (!proxy) throw new Error('The proxy is not running');
      return proxy.forwardOnce(port);
    },
  });
  proxy = await TcpProxy.start(server.port);
  // Slow enough that the cut lands while a large file is moving.
  proxy.limitRate(8 * 1024 * 1024);
  const harness: EngineHarness = createEngineHarness();
  cleanups.push(async () => {
    await harness.engine.shutdown();
    await proxy?.close();
    await server.close();
    await removeTree(root);
    await removeTree(workDir);
  });
  harness.send({
    type: 'ftpConnect',
    connectionId: CONNECTION,
    plan: {
      host: '127.0.0.1',
      port: proxy.port,
      security,
      username: 'alice',
      password: 'secret',
      server: `alice@127.0.0.1 (${security})`,
      maxConnections: 2,
    },
  });
  await harness.waitFor(
    () =>
      harness.events.some((e) => e.type === 'ftpStatus' && e.state === 'ready') ||
      harness.events.some((e) => e.type === 'ftpClosed'),
    10_000,
    'FTP connection',
  );
  expect(harness.events.find((e) => e.type === 'ftpClosed')).toBeUndefined();
  return { server, proxy, harness, workDir };
}

describe('M3 acceptance: FTP queue', () => {
  for (const security of ['none', 'explicit', 'implicit'] as const) {
    it(`moves 500 files up and down through a network cut (${security})`, async () => {
      const { server, proxy, harness, workDir } = await setUp(security);
      const result = await runQueueAcceptance({
        harness,
        connectionId: CONNECTION,
        remoteDir: '/',
        remoteHash: (path) => server.hash(path),
        cutNetwork: () => proxy.cut(),
        workDir,
      });
      expect(result.upload.cutMidFile).toBe(true);
      expect(result.download.cutMidFile).toBe(true);
      expect(result.upload.retried).toBeGreaterThan(0);
      expect(result.download.retried).toBeGreaterThan(0);
      expect(result.upload.ms).toBeLessThan(60_000);
      expect(result.download.ms).toBeLessThan(60_000);
      expect(harness.invalidEvents).toEqual([]);
      // No events leak the password.
      expect(JSON.stringify(harness.events)).not.toContain('secret');
    }, 150_000);
  }
});
