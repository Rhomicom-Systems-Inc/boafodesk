import { describe, expect, it, vi } from 'vitest';
import type { BoafodeskApi } from '@boafodesk/contracts';
import { watchFile } from './file-watch';

const settle = () => new Promise((resolve) => setTimeout(resolve));

function setup() {
  let answer = (): void => undefined;
  const invoke = vi.fn((channel: string) =>
    channel === 'file:watch'
      ? new Promise<void>((resolve) => {
          answer = resolve;
        })
      : Promise.resolve(),
  );
  const api = { invoke, on: () => () => undefined } as unknown as BoafodeskApi;
  const unwatches = () => invoke.mock.calls.filter(([name]) => name === 'file:unwatch').length;
  return { api, unwatches, answer: () => answer() };
}

describe('watchFile', () => {
  it('undoes the watch once when stopped while the request still runs', async () => {
    const { api, unwatches, answer } = setup();
    const stop = watchFile(api, '/a.png', () => undefined);
    stop();
    answer();
    await settle();
    expect(unwatches()).toBe(1);
  });

  it('undoes the watch once when stopped later', async () => {
    const { api, unwatches, answer } = setup();
    const stop = watchFile(api, '/a.png', () => undefined);
    answer();
    await settle();
    stop();
    stop();
    expect(unwatches()).toBe(1);
  });
});
