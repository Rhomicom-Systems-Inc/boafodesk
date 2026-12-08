import { createServer, type Server } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { parseIpv4 } from '../shared/ipv4';
import { classifyConnectError, tcpConnect } from './tcp';

const loopback = parseIpv4('127.0.0.1') as number;
let server: Server | null = null;

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = null;
});

describe('tcpConnect', () => {
  it('classifies errors', () => {
    expect(classifyConnectError('ECONNREFUSED')).toBe('refused');
    expect(classifyConnectError('EPERM')).toBe('denied');
    expect(classifyConnectError('EHOSTUNREACH')).toBe('denied');
    expect(classifyConnectError('ETIMEDOUT')).toBe('silent');
    expect(classifyConnectError(undefined)).toBe('silent');
  });

  it('sees an open and a closed loopback port', async () => {
    server = createServer((socket) => socket.destroy());
    await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('no port');
    const signal = new AbortController().signal;
    expect((await tcpConnect(loopback, address.port, signal)).outcome).toBe('open');
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    server = null;
    expect((await tcpConnect(loopback, address.port, signal)).outcome).toBe('refused');
  });
});
