import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApiError, ApiResponseSummary } from '@boafodesk/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ResolvedRequest } from '../shared/api-host-protocol';
import { ApiFailure } from './errors';
import { runRequest, type RequestDeps } from './request-job';
import { openSpoolFile } from './spool';
import {
  FakeTransport,
  ManualClock,
  settle,
  stalledBody,
  text,
  type FakeHandler,
} from './testing/fakes';

let dir: string;
let spoolPath: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'api-host-test-'));
  spoolPath = join(dir, 'spool-1');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const base: ResolvedRequest = {
  method: 'GET',
  url: 'https://api.example.com/items?q=1',
  headers: [],
  body: null,
  allowRedirectTo: [],
};

function setup(handler: FakeHandler): {
  transport: FakeTransport;
  clock: ManualClock;
  deps: RequestDeps;
} {
  const transport = new FakeTransport(handler);
  const clock = new ManualClock();
  return { transport, clock, deps: { transport, clock, openSpool: openSpoolFile } };
}

async function send(
  deps: RequestDeps,
  request: Partial<ResolvedRequest> = {},
  signal: AbortSignal = new AbortController().signal,
  progress: Array<[number, number | null]> = [],
): Promise<ApiResponseSummary> {
  return runRequest(
    { ...base, ...request },
    { spoolId: 'spool-1', path: spoolPath },
    deps,
    signal,
    (received, length) => progress.push([received, length]),
  );
}

async function failure(promise: Promise<unknown>): Promise<ApiError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ApiFailure) return error.error;
    throw error;
  }
  throw new Error('expected a failure');
}

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false,
  );

describe('runRequest responses', () => {
  it('returns a small text body inline with sizes and headers', async () => {
    const { deps, transport } = setup(() => ({
      status: 200,
      statusText: 'OK',
      headers: [
        ['Content-Type', 'application/json; charset=utf-8'],
        ['Content-Length', '11'],
      ],
      body: [text('{"a":'), text('"b"}')],
    }));
    const response = await send(deps);
    expect(response).toMatchObject({
      status: 200,
      statusText: 'OK',
      finalUrl: 'https://api.example.com/items?q=1',
      redirects: [],
      contentType: 'application/json; charset=utf-8',
      decodedBytes: 9,
      contentLength: 11,
      body: { kind: 'text', text: '{"a":"b"}' },
    });
    expect(response.headers).toEqual([
      { name: 'Content-Type', value: 'application/json; charset=utf-8' },
      { name: 'Content-Length', value: '11' },
    ]);
    expect(transport.sent[0]).toMatchObject({ method: 'GET', body: null });
    expect(await exists(spoolPath)).toBe(false);
  });

  it('reports an empty body without creating a spool file', async () => {
    const { deps } = setup(() => ({ status: 204 }));
    const response = await send(deps);
    expect(response.body).toEqual({ kind: 'empty' });
    expect(await exists(spoolPath)).toBe(false);
  });

  it('decodes the charset the content type names', async () => {
    const { deps } = setup(() => ({
      status: 200,
      headers: [['content-type', 'text/plain; charset=iso-8859-1']],
      body: [Uint8Array.from([0x63, 0x61, 0x66, 0xe9])],
    }));
    expect((await send(deps)).body).toEqual({ kind: 'text', text: 'café' });
  });

  it('measures the total time from sending to the last byte', async () => {
    const { deps, clock } = setup(() => ({
      status: 200,
      headers: [['content-type', 'text/plain']],
      body: () =>
        (async function* () {
          clock.time += 40;
          yield text('a');
          clock.time += 2;
        })(),
    }));
    expect((await send(deps)).timeMs).toBe(42);
  });

  it('writes a binary body to a new 0600 spool file', async () => {
    const bytes = Uint8Array.from([0, 1, 2, 255]);
    const { deps } = setup(() => ({
      status: 200,
      headers: [['content-type', 'image/png']],
      body: [bytes.subarray(0, 2), bytes.subarray(2)],
    }));
    const response = await send(deps);
    expect(response.body).toEqual({ kind: 'binary', bytes: 4, spoolId: 'spool-1' });
    expect(new Uint8Array(await readFile(spoolPath))).toEqual(bytes);
    if (process.platform !== 'win32') expect((await stat(spoolPath)).mode & 0o777).toBe(0o600);
  });

  it('spools text past the inline limit', async () => {
    const chunk = text('x'.repeat(1024 * 1024));
    const { deps } = setup(() => ({
      status: 200,
      headers: [['content-type', 'text/plain']],
      body: [chunk, chunk, chunk],
    }));
    const response = await send(deps);
    expect(response.body).toEqual({ kind: 'spooled', bytes: 3 * 1024 * 1024, spoolId: 'spool-1' });
    expect((await stat(spoolPath)).size).toBe(3 * 1024 * 1024);
  });

  it('sniffs a body without a content type', async () => {
    const plain = setup(() => ({ status: 200, body: [text('hello')] }));
    expect((await send(plain.deps)).body).toEqual({ kind: 'text', text: 'hello' });
    const binary = setup(() => ({ status: 200, body: [Uint8Array.from([104, 0, 105])] }));
    expect((await send(binary.deps)).body).toEqual({
      kind: 'binary',
      bytes: 3,
      spoolId: 'spool-1',
    });
  });

  it('never writes through an existing file at the spool path', async () => {
    await writeFile(spoolPath, 'keep');
    const { deps } = setup(() => ({
      status: 200,
      headers: [['content-type', 'application/octet-stream']],
      body: [text('data')],
    }));
    const error = await failure(send(deps));
    expect(error).toEqual({
      code: 'network',
      message: 'Could not write the response body to a file',
    });
    expect(await readFile(spoolPath, 'utf8')).toBe('keep');
  });

  it('fails with too-large past the header count or header bytes', async () => {
    const many = setup(() => ({
      status: 200,
      headers: Array.from({ length: 201 }, (_, i): [string, string] => [`x-${i}`, 'v']),
    }));
    expect(await failure(send(many.deps))).toEqual({
      code: 'too-large',
      what: 'headers',
      limit: 200,
    });
    const big = setup(() => ({ status: 200, headers: [['x-big', 'v'.repeat(257 * 1024)]] }));
    expect(await failure(send(big.deps))).toEqual({
      code: 'too-large',
      what: 'headers',
      limit: 256 * 1024,
    });
  });

  it('throttles progress events', async () => {
    const { deps, clock } = setup(() => ({
      status: 200,
      headers: [
        ['content-type', 'text/plain'],
        ['content-length', '5'],
      ],
      body: () =>
        (async function* () {
          for (let i = 0; i < 5; i += 1) {
            clock.time += 30;
            yield text('a');
          }
        })(),
    }));
    const progress: Array<[number, number | null]> = [];
    await send(deps, {}, undefined, progress);
    expect(progress).toEqual([
      [1, 5],
      [5, 5],
    ]);
  });
});

describe('runRequest checks before sending', () => {
  it.each([
    'Host',
    'content-length',
    'Referer',
    'Proxy-Authorization',
    'Transfer-Encoding',
    'Keep-Alive',
  ])('refuses the %s header', async (name) => {
    const { deps, transport } = setup(() => ({ status: 200 }));
    const error = await failure(send(deps, { headers: [{ name, value: 'x', secret: false }] }));
    expect(error).toEqual({ code: 'forbidden-header', name, reason: 'forbidden' });
    expect(transport.sent).toHaveLength(0);
  });

  it('refuses CR or LF in a header value or a bad name', async () => {
    for (const header of [
      { name: 'X-A', value: 'a\r\nInjected: 1', secret: false },
      { name: 'X A', value: 'a', secret: false },
      { name: 'X-B\n', value: 'a', secret: false },
    ]) {
      const { deps, transport } = setup(() => ({ status: 200 }));
      expect(await failure(send(deps, { headers: [header] }))).toEqual({
        code: 'forbidden-header',
        name: header.name,
        reason: 'invalid',
      });
      expect(transport.sent).toHaveLength(0);
    }
  });

  it('refuses schemes other than http and https', async () => {
    const { deps, transport } = setup(() => ({ status: 200 }));
    expect((await failure(send(deps, { url: 'file:///etc/passwd' }))).code).toBe('invalid-url');
    expect(transport.sent).toHaveLength(0);
  });
});

describe('runRequest redirects', () => {
  const credentials = [
    { name: 'Authorization', value: 'Bearer abc', secret: true },
    { name: 'Cookie', value: 'sid=1', secret: false },
    { name: 'X-Api-Key', value: 'k-123', secret: true },
    { name: 'X-Trace', value: 't', secret: false },
  ];

  function redirecting(chain: Record<string, [number, string]>): FakeHandler {
    return (request) => {
      const hop = chain[request.url];
      if (hop) return { status: hop[0], headers: [['Location', hop[1]]] };
      return { status: 200, headers: [['content-type', 'text/plain']], body: [text('end')] };
    };
  }

  it('drops credentials and secret headers when the origin changes', async () => {
    const { deps, transport } = setup(
      redirecting({ 'https://api.example.com/a': [302, 'https://other.example.net/b'] }),
    );
    const response = await send(deps, { url: 'https://api.example.com/a', headers: credentials });
    expect(transport.sent[0]?.headers).toHaveLength(4);
    expect(transport.sent[1]?.headers).toEqual([['X-Trace', 't']]);
    expect(response.finalUrl).toBe('https://other.example.net/b');
    expect(response.redirects).toEqual([{ status: 302, url: 'https://api.example.com/a' }]);
  });

  it('treats https to http on the same host as an origin change', async () => {
    const { deps, transport } = setup(
      redirecting({ 'https://api.example.com/a': [301, 'http://api.example.com/a'] }),
    );
    await send(deps, { url: 'https://api.example.com/a', headers: credentials });
    expect(transport.sent[1]?.headers).toEqual([['X-Trace', 't']]);
  });

  it('keeps headers on a same-origin redirect and resolves relative locations', async () => {
    const { deps, transport } = setup(
      redirecting({ 'https://api.example.com/a': [307, '/b?x=1'] }),
    );
    const response = await send(deps, { url: 'https://api.example.com/a', headers: credentials });
    expect(transport.sent[1]?.headers).toHaveLength(4);
    expect(transport.sent[1]?.url).toBe('https://api.example.com/b?x=1');
    expect(response.finalUrl).toBe('https://api.example.com/b?x=1');
  });

  it('does not send dropped headers again after coming back to the first origin', async () => {
    const { deps, transport } = setup(
      redirecting({
        'https://api.example.com/a': [302, 'https://other.example.net/b'],
        'https://other.example.net/b': [302, 'https://api.example.com/c'],
      }),
    );
    await send(deps, { url: 'https://api.example.com/a', headers: credentials });
    expect(transport.sent[2]?.headers).toEqual([['X-Trace', 't']]);
  });

  it('turns 303 into GET without a body and its content headers', async () => {
    const { deps, transport } = setup(redirecting({ 'https://api.example.com/a': [303, '/b'] }));
    await send(deps, {
      method: 'PUT',
      url: 'https://api.example.com/a',
      body: '{}',
      headers: [{ name: 'Content-Type', value: 'application/json', secret: false }],
    });
    expect(transport.sent[1]).toMatchObject({ method: 'GET', body: null, headers: [] });
  });

  it('turns POST into GET on 301 and 302 but keeps PUT', async () => {
    for (const status of [301, 302]) {
      const { deps, transport } = setup(
        redirecting({ 'https://api.example.com/a': [status, '/b'] }),
      );
      await send(deps, { method: 'POST', url: 'https://api.example.com/a', body: 'x' });
      expect(transport.sent[1]).toMatchObject({ method: 'GET', body: null });
      const put = setup(redirecting({ 'https://api.example.com/a': [status, '/b'] }));
      await send(put.deps, { method: 'PUT', url: 'https://api.example.com/a', body: 'x' });
      expect(put.transport.sent[1]).toMatchObject({ method: 'PUT', body: 'x' });
    }
  });

  it('keeps method and body on a same-origin 307 and 308', async () => {
    for (const status of [307, 308]) {
      const { deps, transport } = setup(
        redirecting({ 'https://api.example.com/a': [status, '/b'] }),
      );
      await send(deps, { method: 'POST', url: 'https://api.example.com/a', body: 'x' });
      expect(transport.sent[1]).toMatchObject({ method: 'POST', body: 'x' });
    }
  });

  it('asks before sending a body to another origin', async () => {
    const { deps, transport } = setup(
      redirecting({ 'https://api.example.com/a': [307, 'https://other.example.net/b'] }),
    );
    const error = await failure(
      send(deps, { method: 'POST', url: 'https://api.example.com/a', body: 'x' }),
    );
    expect(error).toEqual({
      code: 'redirect-needs-confirmation',
      status: 307,
      fromOrigin: 'https://api.example.com',
      toOrigin: 'https://other.example.net',
    });
    expect(transport.sent).toHaveLength(1);
  });

  it('follows a cross-origin 308 with a body once the origin is allowed, still dropping secrets', async () => {
    const { deps, transport } = setup(
      redirecting({ 'https://api.example.com/a': [308, 'https://other.example.net/b'] }),
    );
    await send(deps, {
      method: 'POST',
      url: 'https://api.example.com/a',
      body: 'x',
      headers: credentials,
      allowRedirectTo: ['https://other.example.net'],
    });
    expect(transport.sent[1]).toMatchObject({
      method: 'POST',
      body: 'x',
      headers: [['X-Trace', 't']],
    });
  });

  it('follows a cross-origin 307 without a body', async () => {
    const { deps, transport } = setup(
      redirecting({ 'https://api.example.com/a': [307, 'https://other.example.net/b'] }),
    );
    await send(deps, { url: 'https://api.example.com/a' });
    expect(transport.sent[1]?.url).toBe('https://other.example.net/b');
  });

  it('fails on the 11th redirect', async () => {
    const { deps, transport } = setup(() => ({ status: 302, headers: [['location', '/again']] }));
    expect(await failure(send(deps))).toEqual({ code: 'too-many-redirects', limit: 10 });
    expect(transport.sent).toHaveLength(11);
  });

  it('refuses a Location that is not http or https', async () => {
    for (const location of ['file:///etc/passwd', 'javascript:alert(1)', 'ftp://x/']) {
      const { deps, transport } = setup(() => ({ status: 302, headers: [['location', location]] }));
      expect((await failure(send(deps))).code).toBe('invalid-url');
      expect(transport.sent).toHaveLength(1);
    }
  });

  it('treats a 3xx without Location as the final response', async () => {
    const { deps } = setup(() => ({ status: 304 }));
    expect((await send(deps)).status).toBe(304);
  });
});

describe('runRequest failures', () => {
  it('cancels a running request and removes the partial spool file', async () => {
    const stalled = stalledBody();
    const { deps, transport } = setup(() => ({
      status: 200,
      headers: [['content-type', 'application/octet-stream']],
      body: stalled.body,
    }));
    const controller = new AbortController();
    const pending = send(deps, {}, controller.signal);
    await vi.waitFor(async () => expect((await stat(spoolPath)).size).toBe(5));
    controller.abort();
    expect(await failure(pending)).toEqual({ code: 'cancelled' });
    expect(transport.discarded).toBeGreaterThan(0);
    expect(await exists(spoolPath)).toBe(false);
    stalled.stop();
  });

  it('fails with timeout after 60 s without bytes', async () => {
    const stalled = stalledBody();
    const { deps, clock } = setup(() => ({ status: 200, body: stalled.body }));
    const pending = send(deps);
    await settle();
    clock.advance(59_999);
    await settle();
    clock.advance(1);
    expect(await failure(pending)).toEqual({ code: 'timeout', afterMs: 60_000 });
    stalled.stop();
  });

  it('times out while waiting for the response too', async () => {
    const { deps, clock } = setup(() => new Promise(() => undefined));
    const pending = send(deps);
    await settle();
    clock.advance(60_000);
    expect(await failure(pending)).toEqual({ code: 'timeout', afterMs: 60_000 });
  });

  it('maps certificate errors to cert-invalid with the host name', async () => {
    const { deps } = setup(() => new Error('net::ERR_CERT_AUTHORITY_INVALID'));
    expect(
      await failure(send(deps, { url: 'https://self-signed.example.com:8443/x?token=1' })),
    ).toEqual({
      code: 'cert-invalid',
      hostname: 'self-signed.example.com',
      reason: 'net::ERR_CERT_AUTHORITY_INVALID',
      certificate: null,
    });
  });

  it('keeps query strings out of network error messages', async () => {
    const { deps } = setup(
      () => new Error('net::ERR_FAILED at https://api.example.com/x?token=secret#frag'),
    );
    expect(await failure(send(deps))).toEqual({
      code: 'network',
      message: 'net::ERR_FAILED at https://api.example.com/x',
    });
  });

  it('releases the timer when it ends', async () => {
    const { deps, clock } = setup(() => ({ status: 200, body: [text('a')] }));
    await send(deps);
    expect(clock.pending).toBe(0);
  });
});
