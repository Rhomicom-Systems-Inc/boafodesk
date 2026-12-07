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

/**
 * Keeps the last `maxLines` lines of `text`. Lines end with "\n" or "\r\n".
 * A final line without a line break counts as a line.
 */
export function lastLines(text: string, maxLines: number): string {
  if (!Number.isInteger(maxLines) || maxLines <= 0) {
    throw new RangeError('maxLines must be a positive integer');
  }
  let end = text.length;
  if (text.endsWith('\n')) end -= 1;
  let seen = 0;
  for (let index = end - 1; index >= 0; index--) {
    if (text.charCodeAt(index) !== 10) continue;
    seen += 1;
    if (seen === maxLines) return text.slice(index + 1);
  }
  return text;
}
