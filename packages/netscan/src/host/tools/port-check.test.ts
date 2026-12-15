import { createServer, type Server, type AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { PortCheckResult } from '@boafodesk/contracts';
import { connectPort, PORT_CONCURRENCY, runPortCheck, type PortConnector } from './port-check';

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => new Promise((resolve) => server.close(resolve))),
  );
});

async function listen(): Promise<number> {
  const server = createServer((socket) => socket.destroy());
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

/** A port that was free a moment ago. */
async function closedPort(): Promise<number> {
  const port = await listen();
  await new Promise((resolve) => servers.pop()?.close(resolve));
  return port;
}

const local = { address: '127.0.0.1', family: 4 as const };

describe('connectPort', () => {
  it('reports open and closed ports on this computer', async () => {
    const open = await listen();
    const closed = await closedPort();
    const signal = new AbortController().signal;
    const opened = await connectPort('127.0.0.1', open, signal);
    expect(opened.state).toBe('open');
    expect(opened.ms).not.toBeNull();
    expect((await connectPort('127.0.0.1', closed, signal)).state).toBe('closed');
  });
});

describe('runPortCheck', () => {
  it('checks every port and reports each one', async () => {
    const open = await listen();
    const closed = await closedPort();
    const results: PortCheckResult[] = [];
    await runPortCheck(local, [open, closed], new AbortController().signal, (result) =>
      results.push(result),
    );
    expect(results.map((result) => [result.port, result.state]).sort()).toEqual(
      [
        [open, 'open'],
        [closed, 'closed'],
      ].sort(),
    );
  });

  it('keeps at most ten connects in flight', async () => {
    let inFlight = 0;
    let most = 0;
    const connect: PortConnector = async (_address, port) => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return { port, state: 'closed', ms: 1, code: null };
    };
    const ports = Array.from({ length: 100 }, (_, index) => index + 1);
    const seen: number[] = [];
    await runPortCheck(
      local,
      ports,
      new AbortController().signal,
      (result) => seen.push(result.port),
      connect,
    );
    expect(most).toBe(PORT_CONCURRENCY);
    expect(seen.sort((a, b) => a - b)).toEqual(ports);
  });

  it('stops reporting once cancelled', async () => {
    const controller = new AbortController();
    const connect: PortConnector = async (_address, port) => {
      if (port === 3) controller.abort();
      return { port, state: 'closed', ms: 1, code: null };
    };
    const seen: number[] = [];
    await expect(
      runPortCheck(
        local,
        [1, 2, 3, 4, 5],
        controller.signal,
        (result) => seen.push(result.port),
        connect,
      ),
    ).rejects.toBeDefined();
    expect(seen).not.toContain(3);
    expect(seen).not.toContain(5);
  });
});
