import { UserFacingError } from '@boafodesk/contracts';

/** The largest file any importer reads. */
export const MAX_INPUT_BYTES = 10 * 1024 * 1024;
/** The most entries one import reads. */
export const MAX_ENTRIES = 10_000;

/** Shown to the user. Never put file contents in the message, a file may hold passwords. */
export class ImportFormatError extends UserFacingError {
  override readonly name = 'ImportFormatError';
}

export interface ImportedJumpHost {
  host: string;
  port: number;
  username?: string;
}

/** One session read from another app's file, before it becomes a profile or site. */
export interface ImportEntry {
  kind: 'ssh' | 'ftp';
  name: string;
  /** Segments joined with "/". Empty for the top level. */
  folder: string;
  host: string;
  port: number;
  username?: string;
  /** FTP only. */
  security?: 'none' | 'explicit' | 'implicit';
  password?: string;
  identityFile?: string;
  jumpHost?: ImportedJumpHost;
}

export interface SkippedEntry {
  name: string;
  reason: string;
}

export interface ParseResult {
  entries: ImportEntry[];
  /** Entries left out, and entries imported with something missing (the reason says which). */
  skipped: SkippedEntry[];
}

export function assertInputSize(text: string): void {
  if (Buffer.byteLength(text, 'utf8') > MAX_INPUT_BYTES) {
    throw new ImportFormatError('The file is larger than 10 MB.');
  }
}

/** Collects entries up to MAX_ENTRIES and notes once when more were left out. */
export class EntryCollector {
  readonly entries: ImportEntry[] = [];
  readonly skipped: SkippedEntry[] = [];
  private capped = false;

  private get full(): boolean {
    return this.entries.length + this.skipped.length >= MAX_ENTRIES;
  }

  /**
   * Call before reading each further item. True when the cap is reached, with
   * a note added once: the caller stops reading.
   */
  stop(): boolean {
    return this.noteIfFull();
  }

  add(entry: ImportEntry): void {
    if (this.noteIfFull()) return;
    this.entries.push(entry);
  }

  skip(name: string, reason: string): void {
    if (this.noteIfFull()) return;
    this.skipped.push({ name, reason });
  }

  result(): ParseResult {
    return { entries: this.entries, skipped: this.skipped };
  }

  private noteIfFull(): boolean {
    if (!this.full) return false;
    if (!this.capped) {
      this.capped = true;
      this.skipped.push({
        name: '(the rest of the file)',
        reason: `The file has more than ${MAX_ENTRIES} entries. The rest were not read.`,
      });
    }
    return true;
  }
}

/** Reads a TCP port. Undefined when empty, null when present but not a valid port. */
export function parsePort(raw: string | undefined): number | undefined | null {
  const text = raw?.trim() ?? '';
  if (text === '') return undefined;
  if (!/^\d{1,5}$/.test(text)) return null;
  const value = Number(text);
  return value >= 1 && value <= 65535 ? value : null;
}

/** Joins folder segments with "/". A "/" inside a segment would add a level, so it becomes "-". */
export function joinFolder(segments: readonly string[]): string {
  return segments
    .map((segment) => segment.trim().replaceAll('/', '-'))
    .filter((segment) => segment !== '')
    .join('/');
}

/** Decodes a UTF-8 file, or a UTF-16 one when it starts with a byte order mark. */
export function decodeText(data: Uint8Array): string {
  const buffer = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString('utf16le');
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const swapped = Buffer.from(buffer.subarray(2));
    swapped.swap16();
    return swapped.toString('utf16le');
  }
  const text = buffer.toString('utf8');
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}
