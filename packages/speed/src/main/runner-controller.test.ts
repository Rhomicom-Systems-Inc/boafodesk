import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunnerRequest } from '../runner/protocol';
import type { RunnerTestSpec } from './runner-api';
import {
  createRunnerController,
  READY_TIMEOUT_MS,
  RUNNER_MESSAGES,
  TEST_TIMEOUT_MS,
  type RunnerPageEvents,
} from './runner-controller';

const spec: RunnerTestSpec = { testId: 't1', provider: 'cloudflare' };

const result = {
  type: 'result',
  testId: 't1',
  downloadBps: 100e6,
  uploadBps: 20e6,
  latencyMs: 12,
  jitterMs: 1.5,
  server: 'speed.cloudflare.com',
  publicIp: null,
} as const;

interface FakePage {
  events: RunnerPageEvents;
  posted: RunnerRequest[];
  destroyed: number;
}

function setup(options: { failOpen?: boolean } = {}) {
  const pages: FakePage[] = [];
  const logError = vi.fn();
  const openPage = vi.fn((_spec: RunnerTestSpec, events: RunnerPageEvents) => {
    if (options.failOpen) return Promise.reject(new Error('ERR_FILE_NOT_FOUND /secret/path'));
    const page: FakePage = { events, posted: [], destroyed: 0 };
    pages.push(page);
    return Promise.resolve({
      post: (message: RunnerRequest) => page.posted.push(message),
      destroy: () => {
        page.destroyed += 1;
      },
    });
  });
  const runner = createRunnerController({ openPage, logError });
  return { runner, pages, openPage, logError };
}

async function opened(pages: FakePage[]): Promise<FakePage> {
  await vi.waitFor(() => expect(pages.length).toBe(1));
  await Promise.resolve();
  return pages[0] as FakePage;
}

describe('createRunnerController', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends run after ready, forwards progress and resolves with the result', async () => {
    const { runner, pages } = setup();
    const onProgress = vi.fn();
    const promise = runner.run(
      { ...spec, provider: 'librespeed', libreSpeedUrl: 'http://ls.test/' },
      onProgress,
      new AbortController().signal,
    );
    const page = await opened(pages);
    expect(page.posted).toEqual([]);
    page.events.message({ type: 'ready' });
    expect(page.posted).toEqual([
      { type: 'run', testId: 't1', provider: 'librespeed', libreSpeedUrl: 'http://ls.test/' },
    ]);
    page.events.message({
      type: 'progress',
      testId: 't1',
      phase: 'download',
      progress: 0.4,
      downloadBps: 5e6,
      uploadBps: null,
      latencyMs: 10,
    });
    expect(onProgress).toHaveBeenCalledWith({
      phase: 'download',
      progress: 0.4,
      downloadBps: 5e6,
      uploadBps: null,
      latencyMs: 10,
    });
    page.events.message(result);
    await expect(promise).resolves.toEqual({
      downloadBps: 100e6,
      uploadBps: 20e6,
      latencyMs: 12,
      jitterMs: 1.5,
      server: 'speed.cloudflare.com',
      publicIp: null,
    });
    expect(page.destroyed).toBe(1);
    expect(page.posted.some((m) => m.type === 'cancel')).toBe(false);
  });

  it('asks for the public IP only when the spec does and returns it', async () => {
    const { runner, pages } = setup();
    const promise = runner.run(
      { ...spec, recordPublicIp: true },
      () => {},
      new AbortController().signal,
    );
    const page = await opened(pages);
    page.events.message({ type: 'ready' });
    expect(page.posted).toEqual([
      { type: 'run', testId: 't1', provider: 'cloudflare', recordPublicIp: true },
    ]);
    page.events.message({ ...result, publicIp: '203.0.113.7' });
    await expect(promise).resolves.toMatchObject({ publicIp: '203.0.113.7' });
  });

  it('handles ready arriving before the page handle', async () => {
    const posted: RunnerRequest[] = [];
    const runner = createRunnerController({
      openPage: (_spec, events) => {
        events.message({ type: 'ready' });
        return Promise.resolve({ post: (m) => posted.push(m), destroy: () => {} });
      },
    });
    const promise = runner.run(spec, () => {}, new AbortController().signal);
    await vi.waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0]?.type).toBe('run');
    void promise.catch(() => {});
    await runner.dispose();
  });

  it('ignores messages for other tests', async () => {
    const { runner, pages } = setup();
    const onProgress = vi.fn();
    const promise = runner.run(spec, onProgress, new AbortController().signal);
    const page = await opened(pages);
    page.events.message({ type: 'ready' });
    page.events.message({ ...result, testId: 'other' });
    page.events.message(result);
    await expect(promise).resolves.toMatchObject({ downloadBps: 100e6 });
  });

  it('rejects with the page error message', async () => {
    const { runner, pages } = setup();
    const promise = runner.run(spec, () => {}, new AbortController().signal);
    const page = await opened(pages);
    page.events.message({ type: 'ready' });
    page.events.message({ type: 'error', testId: 't1', message: 'Could not reach the server.' });
    await expect(promise).rejects.toThrow('Could not reach the server.');
    expect(page.destroyed).toBe(1);
    expect(page.posted.at(-1)).toEqual({ type: 'cancel', testId: 't1' });
  });

  it('fails on a message that does not match the protocol', async () => {
    const { runner, pages, logError } = setup();
    const promise = runner.run(spec, () => {}, new AbortController().signal);
    const page = await opened(pages);
    page.events.message({ type: 'ready' });
    page.events.message({ type: 'result', testId: 't1', downloadBps: -1 });
    await expect(promise).rejects.toThrow(RUNNER_MESSAGES.invalid);
    expect(logError).toHaveBeenCalled();
  });

  it('sends cancel, closes the page and rejects with AbortError on abort', async () => {
    const { runner, pages } = setup();
    const controller = new AbortController();
    const promise = runner.run(spec, () => {}, controller.signal);
    const page = await opened(pages);
    page.events.message({ type: 'ready' });
    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    expect(page.posted.at(-1)).toEqual({ type: 'cancel', testId: 't1' });
    expect(page.destroyed).toBe(1);
  });

  it('rejects at once when the signal is already aborted', async () => {
    const { runner, openPage } = setup();
    const controller = new AbortController();
    controller.abort();
    await expect(runner.run(spec, () => {}, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    expect(openPage).not.toHaveBeenCalled();
  });

  it('closes a page that finishes opening after an abort', async () => {
    let finishOpen: (() => void) | null = null;
    const destroy = vi.fn();
    const runner = createRunnerController({
      openPage: () =>
        new Promise((resolve) => {
          finishOpen = () => resolve({ post: () => {}, destroy });
        }),
    });
    const controller = new AbortController();
    const promise = runner.run(spec, () => {}, controller.signal);
    controller.abort();
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    (finishOpen as unknown as () => void)();
    await vi.waitFor(() => expect(destroy).toHaveBeenCalledTimes(1));
  });

  it('runs one test at a time', async () => {
    const { runner, pages } = setup();
    const first = runner.run(spec, () => {}, new AbortController().signal);
    await expect(
      runner.run({ ...spec, testId: 't2' }, () => {}, new AbortController().signal),
    ).rejects.toThrow(RUNNER_MESSAGES.busy);
    const page = await opened(pages);
    page.events.message({ type: 'ready' });
    page.events.message(result);
    await first;
    const second = runner.run({ ...spec, testId: 't2' }, () => {}, new AbortController().signal);
    await vi.waitFor(() => expect(pages).toHaveLength(2));
    pages[1]?.events.message({ type: 'ready' });
    pages[1]?.events.message({ ...result, testId: 't2' });
    await expect(second).resolves.toMatchObject({ server: 'speed.cloudflare.com' });
  });

  it('rejects with a safe message when the page cannot load', async () => {
    const { runner, logError } = setup({ failOpen: true });
    const promise = runner.run(spec, () => {}, new AbortController().signal);
    await expect(promise).rejects.toThrow(RUNNER_MESSAGES.loadFailed);
    expect(logError).toHaveBeenCalled();
  });

  it('rejects when the page crashes', async () => {
    const { runner, pages } = setup();
    const promise = runner.run(spec, () => {}, new AbortController().signal);
    const page = await opened(pages);
    page.events.message({ type: 'ready' });
    page.events.gone();
    await expect(promise).rejects.toThrow(RUNNER_MESSAGES.gone);
    expect(page.destroyed).toBe(1);
  });

  it('times out when the page never says ready', async () => {
    const { runner, pages } = setup();
    const promise = runner.run(spec, () => {}, new AbortController().signal);
    const page = await opened(pages);
    const assertion = expect(promise).rejects.toThrow(RUNNER_MESSAGES.notReady);
    vi.advanceTimersByTime(READY_TIMEOUT_MS);
    await assertion;
    expect(page.posted).toEqual([]);
    expect(page.destroyed).toBe(1);
  });

  it('stops a test that runs too long', async () => {
    const { runner, pages } = setup();
    const promise = runner.run(spec, () => {}, new AbortController().signal);
    const page = await opened(pages);
    page.events.message({ type: 'ready' });
    const assertion = expect(promise).rejects.toThrow(RUNNER_MESSAGES.timeout);
    vi.advanceTimersByTime(TEST_TIMEOUT_MS);
    await assertion;
    expect(page.posted.at(-1)).toEqual({ type: 'cancel', testId: 't1' });
    expect(page.destroyed).toBe(1);
  });

  it('stops the running test on dispose and refuses new ones', async () => {
    const { runner, pages } = setup();
    const promise = runner.run(spec, () => {}, new AbortController().signal);
    const page = await opened(pages);
    page.events.message({ type: 'ready' });
    await runner.dispose();
    await expect(promise).rejects.toMatchObject({ name: 'AbortError' });
    expect(page.destroyed).toBe(1);
    await expect(runner.run(spec, () => {}, new AbortController().signal)).rejects.toThrow(
      RUNNER_MESSAGES.closed,
    );
  });
});
