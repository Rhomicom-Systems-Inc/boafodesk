import {
  API_SPEC_REF_DOCS_MAX,
  API_SPEC_REF_TOTAL_MAX_BYTES,
  API_SPEC_TEXT_MAX_BYTES,
  API_SPEC_TIMEOUT_MS,
  type ApiSpecView,
} from '@boafodesk/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { ApiHostRequest, ResolvedRequest } from '../shared/api-host-protocol';
import type { SpecHostRequest } from '../shared/spec-host-protocol';
import {
  ApiHostClient,
  IDLE_STOP_MS,
  MAX_CRASHES,
  type ApiHostLink,
  type FetchOutcome,
} from './api-host-client';
import { createRefFetcher, runSpecJob, type RefFetcher } from './spec-job';
import { FakeProcess, FakeTimers, response, settle } from './test-support';

const request: ResolvedRequest = {
  method: 'GET',
  url: 'https://api.example.com/items',
  headers: [],
  body: null,
  allowRedirectTo: [],
};
const spool = { spoolId: 's1', path: '/tmp/spool/x' };

describe('ApiHostClient', () => {
  const setup = () => {
    const timers = new FakeTimers();
    const children: FakeProcess<ApiHostRequest>[] = [];
    let now = 0;
    const client = new ApiHostClient(
      () => {
        const child = new FakeProcess<ApiHostRequest>();
        children.push(child);
        return child;
      },
      timers,
      () => now,
    );
    return { client, timers, children, advance: (ms: number) => (now += ms) };
  };

  it('forks on demand, relays progress and the result, then stops when idle', async () => {
    const { client, timers, children } = setup();
    expect(children).toHaveLength(0);
    const progress = vi.fn();
    const outcome = client.request('r1', { ...request }, spool, progress);
    const child = children[0]!;
    expect(child.sent[0]).toMatchObject({ type: 'request:start', requestId: 'r1', spool });
    child.emit({ type: 'request:progress', requestId: 'r1', receivedBytes: 5, contentLength: 9 });
    expect(progress).toHaveBeenCalledWith(5, 9);
    child.emit({ type: 'request:done', requestId: 'r1', response: response() });
    expect(await outcome).toEqual({ ok: true, response: response() });

    expect(timers.delays()).toEqual([IDLE_STOP_MS]);
    timers.fire(IDLE_STOP_MS);
    expect(child.sent.at(-1)).toEqual({ type: 'shutdown' });
    timers.fire();
    expect(child.killed).toBe(true);
  });

  it('sends cancel only for a running request and ignores malformed events', async () => {
    const { client, children } = setup();
    const outcome = client.request('r1', { ...request }, spool, () => undefined);
    const child = children[0]!;
    client.cancelRequest('other');
    client.cancelRequest('r1');
    expect(child.sent.at(-1)).toEqual({ type: 'request:cancel', requestId: 'r1' });
    child.emit({ type: 'request:done', requestId: 'r1' });
    child.emit({
      type: 'request:failed',
      requestId: 'r1',
      error: { code: 'cancelled' },
    });
    expect(await outcome).toEqual({ ok: false, error: { code: 'cancelled' } });
  });

  it('fails pending work on a crash and stops forking after repeated crashes', async () => {
    const { client, children, advance } = setup();
    for (let i = 0; i < MAX_CRASHES; i += 1) {
      const outcome = client.fetch(`f${i}`, 'https://a.test/x', ['https://a.test'], 10);
      children[i]!.exit(1);
      expect(await outcome).toMatchObject({ ok: false, error: { code: 'network' } });
    }
    const blocked = await client.fetch('f9', 'https://a.test/x', ['https://a.test'], 10);
    expect(blocked).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('keeps stopping') },
    });
    expect(children).toHaveLength(MAX_CRASHES);
    advance(61_000);
    void client.fetch('f10', 'https://a.test/x', ['https://a.test'], 10);
    expect(children).toHaveLength(MAX_CRASHES + 1);
  });

  it('forks a new process after renew, once the running work is done', async () => {
    const { client, children } = setup();
    const first = client.fetch('f1', 'https://a.test/x', ['https://a.test'], 10);
    client.renew();
    expect(children[0]!.sent.at(-1)).toMatchObject({ type: 'fetch:start' });
    const second = client.fetch('f2', 'https://a.test/x', ['https://a.test'], 10);
    expect(children).toHaveLength(1);
    for (const fetchId of ['f1', 'f2']) {
      children[0]!.emit({
        type: 'fetch:done',
        fetchId,
        text: 'x',
        finalUrl: 'https://a.test/x',
        contentType: null,
      });
    }
    await Promise.all([first, second]);
    void client.fetch('f3', 'https://a.test/x', ['https://a.test'], 10);
    expect(children[0]!.sent.at(-1)).toEqual({ type: 'shutdown' });
    expect(children).toHaveLength(2);
    expect(children[1]!.sent[0]).toMatchObject({ type: 'fetch:start', fetchId: 'f3' });

    client.renew();
    expect(children[1]!.sent.at(-1)).toMatchObject({ type: 'fetch:start' });
    children[1]!.emit({
      type: 'fetch:done',
      fetchId: 'f3',
      text: 'x',
      finalUrl: 'https://a.test/x',
      contentType: null,
    });
    await settle();
    void client.fetch('f4', 'https://a.test/x', ['https://a.test'], 10);
    expect(children).toHaveLength(3);
  });

  it('stops an idle process at once on renew', () => {
    const { client, children } = setup();
    client.renew();
    expect(children).toHaveLength(0);
    void client.fetch('f1', 'https://a.test/x', ['https://a.test'], 10);
    children[0]!.emit({
      type: 'fetch:done',
      fetchId: 'f1',
      text: 'x',
      finalUrl: 'https://a.test/x',
      contentType: null,
    });
    client.renew();
    expect(children[0]!.sent.at(-1)).toEqual({ type: 'shutdown' });
  });

  it('fails pending work and asks the process to stop on quit', async () => {
    const { client, children, timers } = setup();
    const outcome = client.fetch('f1', 'https://a.test/x', ['https://a.test'], 10);
    const stopped = client.stop();
    expect(await outcome).toMatchObject({ ok: false, error: { code: 'network' } });
    expect(children[0]!.sent.at(-1)).toEqual({ type: 'shutdown' });
    children[0]!.exit(0);
    await stopped;
    expect(timers.size).toBe(0);
    expect(await client.fetch('f2', 'https://a.test/x', ['https://a.test'], 10)).toMatchObject({
      ok: false,
    });
  });
});

class FakeLink implements ApiHostLink {
  readonly fetches: {
    fetchId: string;
    url: string;
    allowedOrigins: readonly string[];
    maxBytes: number;
  }[] = [];
  readonly cancelled: string[] = [];
  answer: (url: string, maxBytes: number) => FetchOutcome = (url) => ({
    ok: true,
    text: 'openapi: 3.0.0',
    finalUrl: url,
    contentType: null,
  });
  request(): never {
    throw new Error('Not used');
  }
  cancelRequest(): void {}
  async fetch(
    fetchId: string,
    url: string,
    allowedOrigins: readonly string[],
    maxBytes: number,
  ): Promise<FetchOutcome> {
    this.fetches.push({ fetchId, url, allowedOrigins, maxBytes });
    return this.answer(url, maxBytes);
  }
  cancelFetch(fetchId: string): void {
    this.cancelled.push(fetchId);
  }
  async stop(): Promise<void> {}
}

describe('createRefFetcher', () => {
  let id = 0;
  const newId = () => `id${(id += 1)}`;

  it('fetches only allowed http origins through api-host', async () => {
    const link = new FakeLink();
    const refs = createRefFetcher(() => link, ['https://a.test'], newId);
    expect(await refs.fetch('https://a.test/schemas.yaml')).toMatchObject({ ok: true });
    expect(link.fetches[0]).toMatchObject({
      url: 'https://a.test/schemas.yaml',
      allowedOrigins: ['https://a.test'],
      maxBytes: API_SPEC_TEXT_MAX_BYTES,
    });
    expect(await refs.fetch('https://b.test/x.yaml')).toEqual({
      ok: false,
      error: { code: 'spec-needs-consent', origins: ['https://b.test'] },
    });
    expect(await refs.fetch('file:///etc/passwd')).toMatchObject({
      ok: false,
      error: { code: 'invalid-url' },
    });
    expect(link.fetches).toHaveLength(1);
  });

  it('caps the number of documents and the total size', async () => {
    const link = new FakeLink();
    const refs = createRefFetcher(() => link, ['https://a.test'], newId);
    for (let i = 0; i < API_SPEC_REF_DOCS_MAX; i += 1) await refs.fetch(`https://a.test/${i}`);
    expect(await refs.fetch('https://a.test/last')).toEqual({
      ok: false,
      error: { code: 'spec-too-large', what: 'documents', limit: API_SPEC_REF_DOCS_MAX },
    });

    const big = new FakeLink();
    const chunk = 'x'.repeat(API_SPEC_TEXT_MAX_BYTES);
    big.answer = (url, maxBytes) =>
      maxBytes < API_SPEC_TEXT_MAX_BYTES
        ? { ok: false, error: { code: 'spec-too-large', what: 'document', limit: maxBytes } }
        : { ok: true, text: chunk, finalUrl: url, contentType: null };
    const sized = createRefFetcher(() => big, ['https://a.test'], newId);
    await sized.fetch('https://a.test/1');
    await sized.fetch('https://a.test/2');
    expect(await sized.fetch('https://a.test/3')).toEqual({
      ok: false,
      error: { code: 'spec-too-large', what: 'total', limit: API_SPEC_REF_TOTAL_MAX_BYTES },
    });
    expect(big.fetches[2]!.maxBytes).toBe(
      API_SPEC_REF_TOTAL_MAX_BYTES - 2 * API_SPEC_TEXT_MAX_BYTES,
    );
  });
});

const view: ApiSpecView = {
  format: 'openapi-3.0',
  title: 'Pets',
  apiVersion: '1',
  description: null,
  servers: [],
  tags: [],
  warnings: [],
  remote: false,
  truncated: false,
};

describe('runSpecJob', () => {
  const setup = (refs?: RefFetcher) => {
    const timers = new FakeTimers();
    const child = new FakeProcess<SpecHostRequest>();
    const fetcher: RefFetcher = refs ?? {
      fetch: async (url) => ({ ok: true, text: 'doc', finalUrl: url }),
      cancelAll: vi.fn(),
    };
    const job = runSpecJob(
      { fork: () => child, timers, refs: fetcher },
      'j1',
      'openapi: 3.0.0',
      null,
      ['https://a.test'],
    );
    return { job, child, timers, fetcher };
  };

  it('posts the parse job and returns the view, then kills the process', async () => {
    const { job, child, timers } = setup();
    expect(child.sent[0]).toEqual({
      type: 'parse',
      jobId: 'j1',
      text: 'openapi: 3.0.0',
      baseUrl: null,
      allowedOrigins: ['https://a.test'],
    });
    child.emit({ type: 'done', jobId: 'j1', spec: view });
    expect(await job.result).toMatchObject({ ok: true, spec: { title: 'Pets' } });
    expect(child.killed).toBe(true);
    expect(timers.size).toBe(0);
  });

  it('times out and kills the process', async () => {
    const { job, child, timers } = setup();
    expect(timers.delays()).toEqual([API_SPEC_TIMEOUT_MS]);
    timers.fire(API_SPEC_TIMEOUT_MS);
    expect(await job.result).toEqual({
      ok: false,
      error: { code: 'spec-timeout', afterMs: API_SPEC_TIMEOUT_MS },
    });
    expect(child.killed).toBe(true);
  });

  it('proxies remote ref fetches and answers with fetch:result', async () => {
    const { child } = setup();
    child.emit({ type: 'fetch', jobId: 'j1', fetchId: 'x1', url: 'https://a.test/a.yaml' });
    await settle();
    expect(child.sent[1]).toEqual({
      type: 'fetch:result',
      fetchId: 'x1',
      result: { ok: true, text: 'doc', finalUrl: 'https://a.test/a.yaml' },
    });
  });

  it('fails on a malformed event or an unexpected exit', async () => {
    const malformed = setup();
    malformed.child.emit({ type: 'done', jobId: 'j1', spec: { nope: true } });
    expect(await malformed.job.result).toMatchObject({ ok: false, error: { code: 'parse-error' } });
    expect(malformed.fetcher.cancelAll).toHaveBeenCalled();

    const crashed = setup();
    crashed.child.exit(1);
    expect(await crashed.job.result).toMatchObject({
      ok: false,
      error: { code: 'parse-error', message: 'The spec process stopped unexpectedly.' },
    });
  });
});
