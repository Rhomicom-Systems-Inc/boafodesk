import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import tls from 'node:tls';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { inspectTls } from './tls-tool';
import { ToolError } from './resolve';

const pem = (name: string): string =>
  readFileSync(join(__dirname, 'fixtures', 'tls', name), 'utf8');
const root = pem('root.pem');
const local = { address: '127.0.0.1', family: 4 as const };
const servers: tls.Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))),
  );
});

/** A TLS server on a random local port with one of the test certificates. */
async function serve(name: string, chain: string[] = []): Promise<number> {
  const server = tls.createServer({
    key: pem(`${name}-key.pem`),
    cert: [pem(`${name}.pem`), ...chain].join(''),
  });
  server.on('secureConnection', (socket) => socket.end());
  server.on('tlsClientError', () => undefined);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

const open = (): AbortSignal => new AbortController().signal;

describe('inspectTls', () => {
  it('trusts a chain that ends at a root the test passes in', async () => {
    const port = await serve('leaf');
    const result = await inspectTls(local, port, 'localhost', open(), { ca: () => [root] });
    expect(result.trusted).toBe(true);
    expect(result.trustError).toBeNull();
    expect(result.nameMatches).toBe(true);
    expect(result.expired).toBe(false);
    expect(result.daysToExpiry).toBeGreaterThan(365);
    expect(result.chain[0]?.subject).toBe('CN=localhost');
    expect(result.chain[0]?.issuer).toBe('CN=Boafodesk Test Root');
    expect(result.chain[0]?.altNames).toEqual(['DNS:localhost', 'IP Address:127.0.0.1']);
    expect(result.protocol).toMatch(/^TLSv1\.[23]$/);
    expect(result.cipher).not.toBeNull();
  });

  it('checks the name against the address when no server name is given', async () => {
    const port = await serve('leaf');
    const result = await inspectTls(local, port, null, open(), { ca: () => [root] });
    expect(result.serverName).toBeNull();
    expect(result.nameMatches).toBe(true);
  });

  it('reports an expired certificate', async () => {
    const port = await serve('expired');
    const result = await inspectTls(local, port, 'localhost', open(), { ca: () => [root] });
    expect(result.expired).toBe(true);
    expect(result.daysToExpiry).toBeLessThan(0);
    expect(result.trusted).toBe(false);
    expect(result.trustError).toBe('CERT_HAS_EXPIRED');
  });

  it('reports a name mismatch while the chain is trusted', async () => {
    const port = await serve('wrong-name');
    const result = await inspectTls(local, port, 'localhost', open(), { ca: () => [root] });
    expect(result.trusted).toBe(true);
    expect(result.nameMatches).toBe(false);
  });

  it('shows a self-signed certificate as untrusted', async () => {
    const port = await serve('self-signed');
    const result = await inspectTls(local, port, 'localhost', open(), { ca: () => [root] });
    expect(result.trusted).toBe(false);
    expect(result.trustError).toBe('DEPTH_ZERO_SELF_SIGNED_CERT');
    expect(result.nameMatches).toBe(true);
    expect(result.chain).toHaveLength(1);
  });

  it('shows the test chain as untrusted without its root', async () => {
    const port = await serve('leaf');
    const result = await inspectTls(local, port, 'localhost', open(), {
      ca: () => tls.rootCertificates,
    });
    expect(result.trusted).toBe(false);
    expect(result.trustError).not.toBeNull();
  });

  it('says plainly when the connection is refused', async () => {
    const port = await serve('leaf');
    await new Promise((resolve) => servers.pop()?.close(resolve));
    await expect(inspectTls(local, port, null, open(), { ca: () => [root] })).rejects.toThrow(
      new ToolError('The connection was refused.'),
    );
  });

  it('gives up on a server that never finishes the handshake', async () => {
    const { createServer } = await import('node:net');
    const silent = createServer(() => undefined);
    await new Promise<void>((resolve) => silent.listen(0, '127.0.0.1', resolve));
    const port = (silent.address() as AddressInfo).port;
    try {
      await expect(
        inspectTls(local, port, null, open(), { ca: () => [root], timeoutMs: 200 }),
      ).rejects.toThrow('took too long');
    } finally {
      silent.close();
    }
  });
});
