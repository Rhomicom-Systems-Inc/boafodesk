import { describe, expect, it } from 'vitest';
import { ChunkQueue } from './chunk-queue';

function flow(): { calls: string[]; pause: () => void; resume: () => void } {
  const calls: string[] = [];
  return { calls, pause: () => calls.push('pause'), resume: () => calls.push('resume') };
}

describe('ChunkQueue', () => {
  it('pauses the source past the high-water mark and resumes once drained', async () => {
    const source = flow();
    const queue = new ChunkQueue(source, 4);
    queue.push(new Uint8Array(3));
    expect(source.calls).toEqual([]);
    queue.push(new Uint8Array(3));
    expect(source.calls).toEqual(['pause']);
    queue.end();
    const sizes: number[] = [];
    for await (const chunk of queue) sizes.push(chunk.length);
    expect(sizes).toEqual([3, 3]);
    expect(source.calls).toEqual(['pause', 'resume']);
  });

  it('waits for chunks that arrive later', async () => {
    const queue = new ChunkQueue(flow());
    const read = (async () => {
      const sizes: number[] = [];
      for await (const chunk of queue) sizes.push(chunk.length);
      return sizes;
    })();
    queue.push(new Uint8Array(1));
    await Promise.resolve();
    queue.push(new Uint8Array(2));
    queue.end();
    expect(await read).toEqual([1, 2]);
  });

  it('throws the failure after the queued chunks', async () => {
    const queue = new ChunkQueue(flow());
    queue.push(new Uint8Array(1));
    queue.fail(new Error('net::ERR_CONNECTION_RESET'));
    const iterator = queue[Symbol.asyncIterator]();
    expect((await iterator.next()).value).toHaveLength(1);
    await expect(iterator.next()).rejects.toThrow('net::ERR_CONNECTION_RESET');
  });
});
