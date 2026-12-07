/**
 * Keeps the most recent output of a pty session, bounded by length in UTF-16
 * code units, so a tab that attaches later (for example after moving to
 * another window) can repaint what the shell printed before.
 */
export class ScrollbackBuffer {
  private chunks: string[] = [];
  private size = 0;

  constructor(readonly limit: number) {
    if (!Number.isInteger(limit) || limit <= 0) {
      throw new RangeError('Scrollback limit must be a positive integer');
    }
  }

  get length(): number {
    return this.size;
  }

  append(data: string): void {
    if (data.length === 0) return;
    if (data.length >= this.limit) {
      this.chunks = [data.slice(data.length - this.limit)];
      this.size = this.limit;
      return;
    }
    this.chunks.push(data);
    this.size += data.length;
    while (this.size > this.limit) {
      const first = this.chunks[0];
      if (first === undefined) break;
      const excess = this.size - this.limit;
      if (first.length <= excess) {
        this.chunks.shift();
        this.size -= first.length;
      } else {
        this.chunks[0] = first.slice(excess);
        this.size -= excess;
      }
    }
  }

  /** The buffered output as one string. Joins chunks so repeated calls stay cheap. */
  snapshot(): string {
    if (this.chunks.length > 1) this.chunks = [this.chunks.join('')];
    return this.chunks[0] ?? '';
  }

  clear(): void {
    this.chunks = [];
    this.size = 0;
  }
}
