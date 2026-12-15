/** Bytes in one cached page. */
export const PAGE_BYTES = 64 * 1024;
/** Pages kept at most, so the cache holds 4 MB however large the file is. */
export const PAGE_LIMIT = 64;

/** What a read of one page found. `data` is short or empty at the end of the file. */
export interface PageRead {
  readonly data: Uint8Array;
  readonly size: number;
  readonly mtimeMs: number;
}

/** Reads `length` bytes at `offset`. Resolves null when the file is gone. */
export type PageReader = (offset: number, length: number) => Promise<PageRead | null>;

export interface CachedBytes {
  readonly bytes: Uint8Array;
  /** True when every page of the range is cached. */
  readonly complete: boolean;
}

/**
 * The pages of one file the binary view has read, least recently used first.
 * Pages read before a clear() are dropped when they arrive.
 */
export class PageCache {
  private readonly pages = new Map<number, Uint8Array>();
  private readonly loading = new Map<number, Promise<void>>();
  private generation = 0;

  constructor(
    private readonly read: PageReader,
    /** Called with what each read reports about the file, to notice a change. */
    private readonly onRead: (result: PageRead | null) => void,
    private readonly limit = PAGE_LIMIT,
  ) {}

  get size(): number {
    return this.pages.size;
  }

  clear(): void {
    this.generation += 1;
    this.pages.clear();
    this.loading.clear();
  }

  /**
   * The cached bytes from `offset`, at most `length` of them. Stops early at
   * a page that is not cached or that ends the file.
   */
  peek(offset: number, length: number): CachedBytes {
    const out = new Uint8Array(length);
    let filled = 0;
    while (filled < length) {
      const position = offset + filled;
      const index = Math.floor(position / PAGE_BYTES);
      const page = this.pages.get(index);
      if (page === undefined) return { bytes: out.subarray(0, filled), complete: false };
      this.touch(index, page);
      const from = position - index * PAGE_BYTES;
      if (from >= page.length) break;
      const take = Math.min(page.length - from, length - filled);
      out.set(page.subarray(from, from + take), filled);
      filled += take;
      if (page.length < PAGE_BYTES) break;
    }
    return { bytes: out.subarray(0, filled), complete: true };
  }

  /** Reads every page of the range that is not cached. */
  async load(offset: number, length: number): Promise<void> {
    if (length <= 0) return;
    const first = Math.floor(offset / PAGE_BYTES);
    const last = Math.floor((offset + length - 1) / PAGE_BYTES);
    const pending: Promise<void>[] = [];
    for (let index = first; index <= last; index += 1) {
      if (this.pages.has(index)) continue;
      pending.push(this.loadPage(index));
    }
    await Promise.all(pending);
  }

  private loadPage(index: number): Promise<void> {
    const existing = this.loading.get(index);
    if (existing !== undefined) return existing;
    const generation = this.generation;
    const promise = this.read(index * PAGE_BYTES, PAGE_BYTES).then(
      (result) => {
        if (generation !== this.generation) return;
        this.loading.delete(index);
        this.onRead(result);
        if (result === null) return;
        this.touch(index, result.data);
        while (this.pages.size > this.limit) {
          const oldest = this.pages.keys().next().value as number;
          this.pages.delete(oldest);
        }
      },
      (error: unknown) => {
        if (generation === this.generation) this.loading.delete(index);
        throw error;
      },
    );
    this.loading.set(index, promise);
    return promise;
  }

  private touch(index: number, page: Uint8Array): void {
    this.pages.delete(index);
    this.pages.set(index, page);
  }
}
