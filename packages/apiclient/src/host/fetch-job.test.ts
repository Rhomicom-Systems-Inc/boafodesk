import type { ApiError } from '@boafodesk/contracts';
import { describe, expect, it } from 'vitest';
import { ApiFailure } from './errors';
import { runFetch, type FetchResult } from './fetch-job';
import { FakeTransport, ManualClock, text, type FakeHandler } from './testing/fakes';

const allowed = ['https://specs.example.com'];

function fetchWith(
  handler: FakeHandler,
  url = 'https://specs.example.com/api.yaml',
  maxBytes = 1000,
): { run: Promise<FetchResult>; transport: FakeTransport } {
  const transport = new FakeTransport(handler);
  const run = runFetch(
    url,
    allowed,
    maxBytes,
    { transport, clock: new ManualClock() },
    new AbortController().signal,
  );
  return { run, transport };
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

describe('runFetch', () => {
  it('fetches text with a plain GET and no credentials', async () => {
    const { run, transport } = fetchWith(() => ({
      status: 200,
      headers: [['content-type', 'application/yaml']],
      body: [text('openapi: 3.0.0')],
    }));
    expect(await run).toEqual({
      text: 'openapi: 3.0.0',
      finalUrl: 'https://specs.example.com/api.yaml',
      contentType: 'application/yaml',
    });
    expect(transport.sent[0]?.method).toBe('GET');
    expect(transport.sent[0]?.body).toBeNull();
    expect(transport.sent[0]?.headers.map(([name]) => name)).toEqual(['Accept']);
  });

  it('refuses a first URL outside the allowed origins without sending', async () => {
    const { run, transport } = fetchWith(() => ({ status: 200 }), 'https://evil.example.net/x');
    expect(await failure(run)).toEqual({
      code: 'spec-needs-consent',
      origins: ['https://evil.example.net'],
    });
    expect(transport.sent).toHaveLength(0);
  });

  it('checks the allowed origins on every redirect hop', async () => {
    const { run, transport } = fetchWith((request) =>
      request.url.endsWith('/api.yaml')
        ? { status: 302, headers: [['location', '/moved.yaml']] }
        : request.url.endsWith('/moved.yaml')
          ? { status: 301, headers: [['location', 'http://169.254.169.254/latest']] }
          : { status: 200, body: [text('x')] },
    );
    expect(await failure(run)).toEqual({
      code: 'spec-needs-consent',
      origins: ['http://169.254.169.254'],
    });
    expect(transport.sent.map((request) => request.url)).toEqual([
      'https://specs.example.com/api.yaml',
      'https://specs.example.com/moved.yaml',
    ]);
  });

  it('reports the final URL after allowed redirects', async () => {
    const { run } = fetchWith((request) =>
      request.url.endsWith('/api.yaml')
        ? { status: 308, headers: [['location', 'v2/spec.yaml']] }
        : { status: 200, body: [text('ok')] },
    );
    expect((await run).finalUrl).toBe('https://specs.example.com/v2/spec.yaml');
  });

  it('fails with spec-too-large from Content-Length or from the bytes read', async () => {
    const declared = fetchWith(() => ({ status: 200, headers: [['content-length', '5000']] }));
    expect(await failure(declared.run)).toEqual({
      code: 'spec-too-large',
      what: 'document',
      limit: 1000,
    });
    const streamed = fetchWith(() => ({
      status: 200,
      body: [text('x'.repeat(600)), text('x'.repeat(600))],
    }));
    expect(await failure(streamed.run)).toEqual({
      code: 'spec-too-large',
      what: 'document',
      limit: 1000,
    });
  });

  it('fails on a status that is not 2xx', async () => {
    const { run } = fetchWith(() => ({ status: 404, statusText: 'Not Found' }));
    expect(await failure(run)).toEqual({
      code: 'network',
      message: 'The server answered 404 Not Found',
    });
  });

  it('fails on the 11th redirect', async () => {
    const { run } = fetchWith(() => ({ status: 302, headers: [['location', '/again']] }));
    expect(await failure(run)).toEqual({ code: 'too-many-redirects', limit: 10 });
  });
});
