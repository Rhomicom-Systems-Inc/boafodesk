import { mkdtemp, rm, stat } from 'node:fs/promises';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ResolvedRequest } from '../shared/api-host-protocol';
import { ApiFailure } from './errors';
import { runRequest } from './request-job';
import { openSpoolFile } from './spool';
import { nodeTransport } from './testing/node-transport';
import { realClock } from './transport';

/** What the second origin saw: one entry per request. */
const seenByOther: Array<{
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}> = [];
let first: Server;
let other: Server;
let firstOrigin: string;
let otherOrigin: string;
let dir: string;

function listen(server: Server): Promise<string> {
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`),
    ),
  );
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'api-host-local-'));
  other = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      seenByOther.push({
        method: req.method ?? '',
        url: req.url ?? '',
        headers: req.headers,
        body,
      });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: true }));
    });
  });
  first = createServer((req, res) => {
    const path = req.url ?? '/';
    if (path === '/to-other') {
      res.writeHead(302, { location: `${otherOrigin}/landing` }).end();
    } else if (path === '/to-other-307') {
      res.writeHead(307, { location: `${otherOrigin}/landing` }).end();
    } else if (path === '/big') {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      const chunk = Buffer.alloc(64 * 1024, 7);
      let sent = 0;
      const pump = (): void => {
        while (sent < 5 * 1024 * 1024) {
          sent += chunk.length;
          if (!res.write(chunk)) {
            res.once('drain', pump);
            return;
          }
        }
        res.end();
      };
      pump();
    } else if (path === '/slow') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.write('start');
    } else {
      res.writeHead(200, { 'content-type': 'text/plain' }).end('hello');
    }
  });
  firstOrigin = await listen(first);
  otherOrigin = await listen(other);
});

afterAll(async () => {
  first.closeAllConnections();
  other.closeAllConnections();
  await new Promise((resolve) => first.close(resolve));
  await new Promise((resolve) => other.close(resolve));
  await rm(dir, { recursive: true, force: true });
});

let spools = 0;
function send(request: Partial<ResolvedRequest>, signal = new AbortController().signal) {
  spools += 1;
  return runRequest(
    {
      method: 'GET',
      url: `${firstOrigin}/`,
      headers: [],
      body: null,
      allowRedirectTo: [],
      ...request,
    },
    { spoolId: `s${spools}`, path: join(dir, `spool-${spools}`) },
    { transport: nodeTransport, clock: realClock, openSpool: openSpoolFile },
    signal,
    () => undefined,
  );
}

describe('runRequest against a local HTTP server', () => {
  it('reads a plain response', async () => {
    const response = await send({});
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ kind: 'text', text: 'hello' });
  });

  it('never sends Authorization, Cookie or secret headers to another origin', async () => {
    seenByOther.length = 0;
    const response = await send({
      url: `${firstOrigin}/to-other`,
      headers: [
        { name: 'Authorization', value: 'Bearer top-secret-token', secret: true },
        { name: 'Cookie', value: 'session=abc', secret: false },
        { name: 'X-Custom-Key', value: 'custom-secret-value', secret: true },
        { name: 'X-Plain', value: 'visible', secret: false },
      ],
    });
    expect(response.finalUrl).toBe(`${otherOrigin}/landing`);
    expect(seenByOther).toHaveLength(1);
    const received = seenByOther[0]?.headers ?? {};
    expect(received['x-plain']).toBe('visible');
    expect(received.authorization).toBeUndefined();
    expect(received.cookie).toBeUndefined();
    expect(received['x-custom-key']).toBeUndefined();
    expect(JSON.stringify(received)).not.toMatch(
      /top-secret-token|custom-secret-value|session=abc/,
    );
  });

  it('stops a cross-origin 307 with a body before it reaches the other origin', async () => {
    seenByOther.length = 0;
    await expect(
      send({ method: 'POST', url: `${firstOrigin}/to-other-307`, body: 'payload' }),
    ).rejects.toEqual(
      new ApiFailure({
        code: 'redirect-needs-confirmation',
        status: 307,
        fromOrigin: firstOrigin,
        toOrigin: otherOrigin,
      }),
    );
    expect(seenByOther).toHaveLength(0);
  });

  it('streams a large binary body to the spool file', async () => {
    const response = await send({ url: `${firstOrigin}/big` });
    expect(response.body).toMatchObject({ kind: 'binary', bytes: 5 * 1024 * 1024 });
    expect((await stat(join(dir, `spool-${spools}`))).size).toBe(5 * 1024 * 1024);
  });

  it('cancels a slow response', async () => {
    const controller = new AbortController();
    const pending = send({ url: `${firstOrigin}/slow` }, controller.signal);
    setTimeout(() => controller.abort(), 50);
    await expect(pending).rejects.toEqual(new ApiFailure({ code: 'cancelled' }));
  });
});
