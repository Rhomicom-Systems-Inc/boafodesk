import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MatchRunner, type WorkerLike } from './match-runner';
import { createInProcessWorker } from './test-worker';
import { handleRequest } from './worker-logic';

describe('handleRequest', () => {
  it('finds matches', () => {
    const response = handleRequest({
      type: 'search',
      text: 'foo bar\nfoo',
      source: 'foo',
      flags: 'g',
      limit: 10,
    });
    expect(response.type === 'search' && response.matches.map((m) => m.line)).toEqual([1, 2]);
  });

  it('replaces and counts', () => {
    const response = handleRequest({
      type: 'replace',
      text: 'a-b\r\n',
      source: '(\\w)-(\\w)',
      flags: 'g',
      replacement: '$2-$1',
      literal: false,
    });
    expect(response).toEqual({ type: 'replace', text: 'b-a\r\n', count: 1 });
  });
});

describe('MatchRunner with an in-process worker', () => {
  it('returns the worker response', async () => {
    const runner = new MatchRunner(createInProcessWorker, 1000);
    const result = await runner.run({
      type: 'search',
      text: 'x',
      source: 'x',
      flags: 'g',
      limit: 5,
    });
    expect(result.ok).toBe(true);
    runner.stop();
  });

  it('times out with a tiny budget and starts a fresh worker afterwards', async () => {
    let created = 0;
    let terminated = 0;
    const silent: WorkerLike = {
      postMessage: () => undefined,
      on: () => undefined,
      terminate: () => {
        terminated++;
        return Promise.resolve(0);
      },
    };
    const runner = new MatchRunner(() => {
      created++;
      return created === 1 ? silent : createInProcessWorker();
    }, 20);
    const request = { type: 'search', text: 'x', source: 'x', flags: 'g', limit: 5 } as const;
    expect(await runner.run(request)).toEqual({ ok: false, reason: 'timeout' });
    expect(terminated).toBe(1);
    expect((await runner.run(request)).ok).toBe(true);
    expect(created).toBe(2);
  });

  it('stop ends a pending run', async () => {
    const silent: WorkerLike = {
      postMessage: () => undefined,
      on: () => undefined,
      terminate: () => Promise.resolve(0),
    };
    const runner = new MatchRunner(() => silent, 5000);
    const pending = runner.run({ type: 'search', text: 'x', source: 'x', flags: 'g', limit: 5 });
    runner.stop();
    expect(await pending).toEqual({ ok: false, reason: 'stopped' });
  });
});

describe('MatchRunner with a real worker thread', () => {
  let folder: string;
  beforeEach(async () => {
    folder = await mkdtemp(join(tmpdir(), 'kd-worker-'));
  });
  afterEach(async () => {
    await rm(folder, { recursive: true, force: true });
  });

  it('ends a catastrophic regex on time', async () => {
    const file = join(folder, 'slow-worker.mjs');
    await writeFile(
      file,
      `import { parentPort } from 'node:worker_threads';
parentPort.on('message', (request) => {
  const text = request.text;
  parentPort.postMessage({ type: 'search', matches: new RegExp(request.source).test(text) ? [] : [] });
});
`,
    );
    const runner = new MatchRunner(() => new Worker(file) as unknown as WorkerLike, 150);
    const started = Date.now();
    const result = await runner.run({
      type: 'search',
      text: `${'a'.repeat(40)}b`,
      source: '(a+)+$',
      flags: '',
      limit: 5,
    });
    expect(result).toEqual({ ok: false, reason: 'timeout' });
    expect(Date.now() - started).toBeLessThan(3000);
    const quick = await runner.run({
      type: 'search',
      text: 'ab',
      source: 'a',
      flags: '',
      limit: 5,
    });
    expect(quick.ok).toBe(true);
    runner.stop();
  });
});
