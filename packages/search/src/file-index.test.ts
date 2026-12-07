import { describe, expect, it } from 'vitest';
import { FileIndex } from './file-index';

function setup() {
  const calls: string[] = [];
  const clock = { now: 1000 };
  const index = new FileIndex(
    (root) => {
      calls.push(root);
      return Promise.resolve({ files: [`${root}-a.ts`, `${root}-b.ts`], truncated: false });
    },
    () => clock.now,
  );
  return { index, calls, clock };
}

describe('FileIndex', () => {
  it('lists every root once and caches the result', async () => {
    const { index, calls } = setup();
    const first = await index.files(['/p1', '/p2']);
    expect(first.map((f) => `${f.root}:${f.relative}`)).toEqual([
      '/p1:/p1-a.ts',
      '/p1:/p1-b.ts',
      '/p2:/p2-a.ts',
      '/p2:/p2-b.ts',
    ]);
    await index.files(['/p1', '/p2']);
    expect(calls).toEqual(['/p1', '/p2']);
  });

  it('refreshes a list older than 30 seconds and serves the old one meanwhile', async () => {
    const { index, calls, clock } = setup();
    await index.files(['/p']);
    clock.now += 31_000;
    const stale = await index.files(['/p']);
    expect(stale).toHaveLength(2);
    expect(calls).toEqual(['/p', '/p']);
  });

  it('does not refresh a fresh list', async () => {
    const { index, calls, clock } = setup();
    await index.files(['/p']);
    clock.now += 10_000;
    index.refreshStale(['/p']);
    expect(calls).toEqual(['/p']);
  });

  it('loads again after invalidate', async () => {
    const { index, calls } = setup();
    await index.files(['/p']);
    index.invalidate();
    await index.files(['/p']);
    expect(calls).toEqual(['/p', '/p']);
  });

  it('shares one request between concurrent callers', async () => {
    const { index, calls } = setup();
    await Promise.all([index.files(['/p']), index.files(['/p'])]);
    expect(calls).toEqual(['/p']);
  });

  it('shows no files for a root that fails to list', async () => {
    const index = new FileIndex(() => Promise.reject(new Error('gone')));
    expect(await index.files(['/p'])).toEqual([]);
  });
});
