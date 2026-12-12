/** Something that can stop and restart delivering chunks, like a readable stream. */
export interface Flow {
  pause(): void;
  resume(): void;
}

/** Bytes queued before the source is paused. */
export const HIGH_WATER_BYTES = 1024 * 1024;

/**
 * Turns pushed chunks into an async iterable with backpressure: when more
 * than highWaterBytes wait unread, the source is paused, and it is resumed
 * once the reader has taken them all.
 */
export class ChunkQueue implements AsyncIterable<Uint8Array> {
  private readonly chunks: Uint8Array[] = [];
  private queuedBytes = 0;
  private paused = false;
  private ended = false;
  private error: Error | null = null;
  private wake: (() => void) | null = null;

  constructor(
    private readonly flow: Flow,
    private readonly highWaterBytes: number = HIGH_WATER_BYTES,
  ) {}

  push(chunk: Uint8Array): void {
    if (this.ended || this.error) return;
    this.chunks.push(chunk);
    this.queuedBytes += chunk.length;
    if (!this.paused && this.queuedBytes > this.highWaterBytes) {
      this.paused = true;
      this.flow.pause();
    }
    this.notify();
  }

  end(): void {
    this.ended = true;
    this.notify();
  }

  fail(error: Error): void {
    if (this.ended || this.error) return;
    this.error = error;
    this.notify();
  }

  async *[Symbol.asyncIterator](): AsyncIterator<Uint8Array> {
    for (;;) {
      const chunk = this.chunks.shift();
      if (chunk !== undefined) {
        this.queuedBytes -= chunk.length;
        if (this.paused && this.chunks.length === 0) {
          this.paused = false;
          this.flow.resume();
        }
        yield chunk;
        continue;
      }
      if (this.error) throw this.error;
      if (this.ended) return;
      await new Promise<void>((resolve) => {
        this.wake = resolve;
      });
    }
  }

  private notify(): void {
    const wake = this.wake;
    this.wake = null;
    wake?.();
  }
}
