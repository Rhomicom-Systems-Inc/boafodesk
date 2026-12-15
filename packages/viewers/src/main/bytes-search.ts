import type { FileHandle } from 'node:fs/promises';
import iconv from 'iconv-lite';
import {
  BINARY_SEARCH_PATTERN_MAX,
  BYTES_READ_MAX,
  type BinarySearchEvent,
  type BinarySearchPattern,
  type InvokeRequest,
  type InvokeResponse,
  type PathAccess,
} from '@boafodesk/contracts';
import { openGrantedFile, readFully } from './bytes';

/** Each read covers this many new bytes, plus the pattern's length less one from the read before. */
export const SEARCH_CHUNK_BYTES = BYTES_READ_MAX;
/** Progress events go out at most this often. */
export const SEARCH_PROGRESS_MS = 250;
/**
 * Most searches one window may run at once. A tab has one at a time, so this
 * only stops a page that makes up tab ids from starting reads without end.
 */
export const SEARCHES_PER_WINDOW_MAX = 16;

type SendEvent = (windowId: number, event: BinarySearchEvent) => void;

interface Running {
  readonly windowId: number;
  readonly tabId: string;
  cancelled: boolean;
}

export interface ByteSearchOptions {
  readonly now?: () => number;
  /** Lets other work run between chunks. Tests may pass a counting one. */
  readonly yieldTurn?: () => Promise<void>;
  readonly chunkBytes?: number;
}

/** The bytes a pattern stands for, or null when a text pattern is over the limit once encoded. */
export function patternBytes(pattern: BinarySearchPattern): Uint8Array | null {
  const bytes =
    pattern.kind === 'hex'
      ? pattern.bytes
      : new Uint8Array(iconv.encode(pattern.text, pattern.encoding, { addBOM: false }));
  if (bytes.length === 0 || bytes.length > BINARY_SEARCH_PATTERN_MAX) return null;
  return bytes;
}

const yieldToEventLoop = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/**
 * Main's side of the binary view's search. Each search reads a granted file
 * read-only, from `from` to the size it had when the search started, in
 * chunks that overlap by the pattern's length less one byte, so a match
 * across a chunk edge is found. One search per (window, tab): a new start
 * cancels the one before. Events go to the window that started the search.
 */
export class ByteSearches {
  private readonly running = new Map<string, Running>();
  private readonly now: () => number;
  private readonly yieldTurn: () => Promise<void>;
  private readonly chunkBytes: number;

  constructor(
    private readonly access: () => PathAccess,
    private readonly send: SendEvent,
    options: ByteSearchOptions = {},
  ) {
    this.now = options.now ?? Date.now;
    this.yieldTurn = options.yieldTurn ?? yieldToEventLoop;
    this.chunkBytes = options.chunkBytes ?? SEARCH_CHUNK_BYTES;
  }

  /** How many searches are running. For tests. */
  get size(): number {
    return this.running.size;
  }

  async start(
    windowId: number,
    request: InvokeRequest<'viewer:bytes:search:start'>,
  ): Promise<InvokeResponse<'viewer:bytes:search:start'>> {
    if (this.running.has(request.searchId)) throw new Error('The search id is in use');
    const pattern = patternBytes(request.pattern);
    // The grant is checked first, so a path no grant names always throws.
    const opened = await openGrantedFile(request.path, this.access());
    if (!opened.ok) return opened;
    if (pattern === null) {
      await opened.handle.close();
      return { ok: false, reason: 'pattern-too-long' };
    }
    for (const [id, search] of this.running) {
      if (search.windowId === windowId && search.tabId === request.tabId) this.cancelRun(id);
    }
    const inWindow = [...this.running.values()].filter((s) => s.windowId === windowId).length;
    if (inWindow >= SEARCHES_PER_WINDOW_MAX) {
      await opened.handle.close();
      throw new Error('Too many searches are running in this window');
    }
    const run: Running = { windowId, tabId: request.tabId, cancelled: false };
    this.running.set(request.searchId, run);
    void this.scan(request.searchId, run, opened.handle, opened.info.size, request.from, pattern);
    return { ok: true };
  }

  /** Stops a search of this window. Ignored for any other id. */
  cancel(windowId: number, searchId: string): void {
    if (this.running.get(searchId)?.windowId === windowId) this.cancelRun(searchId);
  }

  /** Stops every search of a window, when its page closes, reloads, navigates or crashes. */
  cancelWindow(windowId: number): void {
    for (const [id, search] of this.running) if (search.windowId === windowId) this.cancelRun(id);
  }

  private cancelRun(searchId: string): void {
    const run = this.running.get(searchId);
    if (!run || run.cancelled) return;
    run.cancelled = true;
    // The scan sees the flag at its next chunk and closes the file. The event goes now.
    this.running.delete(searchId);
    this.send(run.windowId, { searchId, event: { type: 'cancelled' } });
  }

  private finish(searchId: string, run: Running, event: BinarySearchEvent['event']): void {
    if (run.cancelled) return;
    this.running.delete(searchId);
    this.send(run.windowId, { searchId, event });
  }

  private async scan(
    searchId: string,
    run: Running,
    handle: FileHandle,
    size: number,
    from: number,
    pattern: Uint8Array,
  ): Promise<void> {
    const overlap = pattern.length - 1;
    const buffer = Buffer.alloc(this.chunkBytes + overlap);
    let position = from;
    let lastProgress = this.now();
    try {
      while (position < size) {
        if (run.cancelled) return;
        const want = Math.min(buffer.length, size - position);
        const read = await readFully(handle, buffer.subarray(0, want), position);
        if (run.cancelled) return;
        const index = buffer.subarray(0, read).indexOf(pattern);
        if (index >= 0) {
          this.finish(searchId, run, { type: 'found', offset: position + index });
          return;
        }
        // The file got shorter, or this was the last chunk.
        if (read < want || position + read >= size) break;
        position += read - overlap;
        const at = this.now();
        if (at - lastProgress >= SEARCH_PROGRESS_MS) {
          lastProgress = at;
          this.send(run.windowId, {
            searchId,
            event: { type: 'progress', scanned: position, size },
          });
        }
        await this.yieldTurn();
      }
      this.finish(searchId, run, { type: 'found', offset: null });
    } catch (error) {
      console.error('[viewers] A binary search could not read the file:', error);
      this.finish(searchId, run, { type: 'failed', reason: 'missing' });
    } finally {
      await handle.close().catch((error: unknown) => {
        console.error('[viewers] Could not close a searched file:', error);
      });
    }
  }
}
