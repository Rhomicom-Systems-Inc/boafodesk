import { describe, expect, it, vi } from 'vitest';
import type { RunnerEvent } from './protocol';
import {
  abortError,
  SafeError,
  type ProviderProgress,
  type ProviderResult,
  type SpeedProvider,
} from './providers/types';
import { PROGRESS_INTERVAL_MS, SERVE_MESSAGES, serveRunner, type RunnerPort } from './serve';

class FakePort implements RunnerPort {
  onmessage: ((event: MessageEvent) => void) | null = null;
  readonly sent: RunnerEvent[] = [];
  postMessage(message: RunnerEvent): void {
    this.sent.push(message);
  }
  send(data: unknown): void {
    this.onmessage?.(new MessageEvent('message', { data }));
  }
}

const result: ProviderResult = {
  downloadBps: 50e6,
  uploadBps: 10e6,
  latencyMs: 20,
  jitterMs: 2,
  server: 'example',
  publicIp: null,
};

interface Controlled {
  provider: SpeedProvider;
  progress(value: ProviderProgress): void;
  finish(value: ProviderResult): void;
  fail(error: unknown): void;
  signal(): AbortSignal;
}

function controlled(): Controlled {
  let onProgress: (value: ProviderProgress) => void = () => {};
  let resolve: (value: ProviderResult) => void = () => {};
  let reject: (error: unknown) => void = () => {};
  let signal: AbortSignal | null = null;
  return {
    provider: {
      run(progress, runSignal) {
        onProgress = progress;
        signal = runSignal;
        return new Promise((res, rej) => {
          resolve = res;
          reject = rej;
          runSignal.addEventListener('abort', () => rej(abortError()));
        });
      },
    },
    progress: (value) => onProgress(value),
    finish: (value) => resolve(value),
    fail: (error) => reject(error),
    signal: () => signal as unknown as AbortSignal,
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function progress(phase: ProviderProgress['phase'], value: number): ProviderProgress {
  return { phase, progress: value, downloadBps: 1e6, uploadBps: null, latencyMs: 5 };
}

describe('serveRunner', () => {
  it('posts ready, then progress and the result of a run', async () => {
    const port = new FakePort();
    const test = controlled();
    const factory = vi.fn(() => test.provider);
    serveRunner(port, factory, { now: () => 0 });
    expect(port.sent).toEqual([{ type: 'ready' }]);

    port.send({ type: 'run', testId: 't1', provider: 'cloudflare' });
    expect(factory).toHaveBeenCalledWith({ type: 'run', testId: 't1', provider: 'cloudflare' });
    test.progress(progress('download', 0.5));
    test.finish({ ...result, server: 'x'.repeat(300) });
    await flush();

    expect(port.sent.slice(1)).toEqual([
      {
        type: 'progress',
        testId: 't1',
        phase: 'starting',
        progress: 0,
        downloadBps: null,
        uploadBps: null,
        latencyMs: null,
      },
      {
        type: 'progress',
        testId: 't1',
        phase: 'download',
        progress: 0.5,
        downloadBps: 1e6,
        uploadBps: null,
        latencyMs: 5,
      },
      { type: 'result', testId: 't1', ...result, server: 'x'.repeat(256) },
    ]);
  });

  it('passes the public IP on only when the run asked for it', async () => {
    const port = new FakePort();
    const tests = [controlled(), controlled(), controlled()];
    let next = 0;
    serveRunner(port, () => tests[next++]!.provider, { now: () => 0 });
    const lastResult = () => port.sent.filter((e) => e.type === 'result').at(-1);

    port.send({ type: 'run', testId: 'a', provider: 'cloudflare', recordPublicIp: true });
    tests[0]!.finish({ ...result, publicIp: '203.0.113.7' });
    await flush();
    expect(lastResult()).toMatchObject({ testId: 'a', publicIp: '203.0.113.7' });

    port.send({ type: 'run', testId: 'b', provider: 'cloudflare' });
    tests[1]!.finish({ ...result, publicIp: '203.0.113.7' });
    await flush();
    expect(lastResult()).toMatchObject({ testId: 'b', publicIp: null });

    port.send({ type: 'run', testId: 'c', provider: 'cloudflare', recordPublicIp: true });
    tests[2]!.finish({ ...result, publicIp: 'not an address' });
    await flush();
    expect(lastResult()).toMatchObject({ testId: 'c', publicIp: null });
  });

  it('throttles progress within a phase but passes phase changes', () => {
    const port = new FakePort();
    const test = controlled();
    let now = 0;
    serveRunner(port, () => test.provider, { now: () => now });
    port.send({ type: 'run', testId: 't1', provider: 'cloudflare' });
    test.progress(progress('latency', 0.1));
    now = 50;
    test.progress(progress('latency', 0.2));
    now = 60;
    test.progress(progress('download', 0.3));
    now = 60 + PROGRESS_INTERVAL_MS - 1;
    test.progress(progress('download', 0.4));
    now = 60 + PROGRESS_INTERVAL_MS;
    test.progress(progress('download', 0.5));
    const values = port.sent.flatMap((e) => (e.type === 'progress' ? [e.progress] : []));
    expect(values).toEqual([0, 0.1, 0.3, 0.5]);
  });

  it('cleans values that would break the protocol', () => {
    const port = new FakePort();
    const test = controlled();
    serveRunner(port, () => test.provider, { now: () => 1000 });
    port.send({ type: 'run', testId: 't1', provider: 'cloudflare' });
    test.progress({
      phase: 'upload',
      progress: 1.7,
      downloadBps: Number.NaN,
      uploadBps: -5,
      latencyMs: Infinity,
    });
    expect(port.sent.at(-1)).toMatchObject({
      progress: 1,
      downloadBps: null,
      uploadBps: null,
      latencyMs: null,
    });
  });

  it('posts only safe error messages', async () => {
    const port = new FakePort();
    const tests = [controlled(), controlled()];
    const logError = vi.fn();
    let next = 0;
    serveRunner(port, () => (tests[next++] as Controlled).provider, { logError });
    port.send({ type: 'run', testId: 't1', provider: 'cloudflare' });
    tests[0]?.fail(new SafeError('Could not reach the server.'));
    await flush();
    port.send({ type: 'run', testId: 't2', provider: 'cloudflare' });
    tests[1]?.fail(new TypeError('Failed to fetch https://host/x?token=secret'));
    await flush();
    const errors = port.sent.filter((e) => e.type === 'error');
    expect(errors).toEqual([
      { type: 'error', testId: 't1', message: 'Could not reach the server.' },
      { type: 'error', testId: 't2', message: SERVE_MESSAGES.failed },
    ]);
    expect(logError).toHaveBeenCalledTimes(1);
  });

  it('reports a provider that cannot be created', async () => {
    const port = new FakePort();
    serveRunner(port, () => {
      throw new SafeError('Set the server address first.');
    });
    port.send({ type: 'run', testId: 't1', provider: 'librespeed' });
    await flush();
    expect(port.sent.at(-1)).toEqual({
      type: 'error',
      testId: 't1',
      message: 'Set the server address first.',
    });
  });

  it('refuses a second run while one is running', async () => {
    const port = new FakePort();
    const test = controlled();
    serveRunner(port, () => test.provider);
    port.send({ type: 'run', testId: 't1', provider: 'cloudflare' });
    port.send({ type: 'run', testId: 't2', provider: 'cloudflare' });
    await flush();
    expect(port.sent.at(-1)).toEqual({ type: 'error', testId: 't2', message: SERVE_MESSAGES.busy });
  });

  it('aborts the matching run on cancel and posts nothing more', async () => {
    const port = new FakePort();
    const test = controlled();
    serveRunner(port, () => test.provider);
    port.send({ type: 'run', testId: 't1', provider: 'cloudflare' });
    port.send({ type: 'cancel', testId: 'other' });
    expect(test.signal().aborted).toBe(false);
    const before = port.sent.length;
    port.send({ type: 'cancel', testId: 't1' });
    expect(test.signal().aborted).toBe(true);
    await flush();
    expect(port.sent.length).toBe(before);
  });

  it('ignores messages that do not match the protocol', () => {
    const port = new FakePort();
    const factory = vi.fn();
    serveRunner(port, factory);
    port.send({ type: 'run', testId: '', provider: 'cloudflare' });
    port.send({ type: 'run', testId: 't1', provider: 'other' });
    port.send('hello');
    expect(factory).not.toHaveBeenCalled();
    expect(port.sent).toEqual([{ type: 'ready' }]);
  });
});
