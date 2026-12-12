import { API_SPEC_WARNINGS_MAX } from '@boafodesk/contracts';
import { clip } from './text';

/** Warnings of one parse job, capped at API_SPEC_WARNINGS_MAX. Repeats are kept once. */
export class Warnings {
  readonly list: Array<{ message: string; path: string | null }> = [];
  private readonly seen = new Set<string>();
  /** Some warnings were dropped at the cap. */
  truncated = false;

  add(message: string, path: string | null = null): void {
    const key = `${message}\u0000${path ?? ''}`;
    if (this.seen.has(key)) return;
    if (this.list.length >= API_SPEC_WARNINGS_MAX) {
      this.truncated = true;
      return;
    }
    this.seen.add(key);
    this.list.push({
      message: clip(message, 16 * 1024),
      path: path === null ? null : clip(path, 4096),
    });
  }
}
