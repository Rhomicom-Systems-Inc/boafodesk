import { describe, expect, it } from 'vitest';
import { PAGE_BYTES, PAGE_LIMIT, PageCache, type PageRead } from './page-cache';

/** A file of `size` bytes where each byte is its offset modulo 251. */
function fakeFile(size: number) {
  const reads: number[] = [];
  const read = (offset: number, length: number): Promise<PageRead> => {
    reads.push(offset);
    const end = Math.min(size, offset + length);
    const data = new Uint8Array(Math.max(0, end - offset));
    for (let i = 0; i < data.length; i += 1) data[i] = (offset + i) % 251;
    return Promise.resolve({ data, size, mtimeMs: 1 });
  };
  return { read, reads };
}

describe('PageCache', () => {
  it('reads each page once and joins pages for a range across them', async () => {
    const file = fakeFile(PAGE_BYTES * 3);
    const cache = new PageCache(file.read, () => undefined);
    expect(cache.peek(PAGE_BYTES - 2, 4).complete).toBe(false);
    await Promise.all([cache.load(PAGE_BYTES - 2, 4), cache.load(PAGE_BYTES - 2, 4)]);
    expect(file.reads).toEqual([0, PAGE_BYTES]);
    const { bytes, complete } = cache.peek(PAGE_BYTES - 2, 4);
    expect(complete).toBe(true);
    expect(Array.from(bytes)).toEqual([0, 1, 2, 3].map((i) => (PAGE_BYTES - 2 + i) % 251));
  });

  it('stops at the end of the file', async () => {
    const file = fakeFile(PAGE_BYTES + 10);
    const cache = new PageCache(file.read, () => undefined);
    await cache.load(PAGE_BYTES, PAGE_BYTES);
    expect(cache.peek(PAGE_BYTES + 5, 100).bytes.length).toBe(5);
    await cache.load(PAGE_BYTES * 4, 10);
    expect(cache.peek(PAGE_BYTES * 4, 10)).toMatchObject({ complete: true });
    expect(cache.peek(PAGE_BYTES * 4, 10).bytes.length).toBe(0);
  });

  it(`keeps at most ${PAGE_LIMIT} pages, dropping the least recently used`, async () => {
    const file = fakeFile(PAGE_BYTES * (PAGE_LIMIT + 10));
    const cache = new PageCache(file.read, () => undefined);
    await cache.load(0, PAGE_BYTES);
    for (let page = 1; page < PAGE_LIMIT + 5; page += 1) {
      await cache.load(page * PAGE_BYTES, 1);
      cache.peek(0, 1);
    }
    expect(cache.size).toBe(PAGE_LIMIT);
    expect(cache.peek(0, 1).complete).toBe(true);
    expect(cache.peek(PAGE_BYTES, 1).complete).toBe(false);
  });

  it('drops reads that arrive after a clear', async () => {
    let finish: (value: PageRead) => void = () => undefined;
    const cache = new PageCache(
      () => new Promise<PageRead>((resolve) => (finish = resolve)),
      () => undefined,
    );
    const loading = cache.load(0, 1);
    cache.clear();
    finish({ data: Uint8Array.of(1), size: 1, mtimeMs: 1 });
    await loading;
    expect(cache.size).toBe(0);
  });

  it('reports what each read found, including a file that is gone', async () => {
    const seen: (PageRead | null)[] = [];
    const cache = new PageCache(
      () => Promise.resolve(null),
      (result) => seen.push(result),
    );
    await cache.load(0, 1);
    expect(seen).toEqual([null]);
    expect(cache.peek(0, 1).complete).toBe(false);
  });
});
