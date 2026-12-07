/**
 * Parses an OSC 7 payload, "file://host/path" with a percent-encoded path.
 * Windows paths such as "file://host/C:/Users/me" come back as "C:/Users/me".
 * Returns null for anything else.
 */
export function parseOsc7(data: string): { host: string; path: string } | null {
  const match = /^file:\/\/([^/]*)(\/.*)$/.exec(data);
  if (!match) return null;
  let path: string;
  try {
    path = decodeURIComponent(match[2] ?? '/');
  } catch {
    return null;
  }
  if (path.includes('\0')) return null;
  if (/^\/[A-Za-z]:(\/|$)/.test(path)) path = path.slice(1);
  return { host: match[1] ?? '', path };
}

const MAX_PENDING = 8192;
const OSC7_START = '\x1b]7;';

/**
 * Finds OSC 7 folder reports in a stream of pty output that arrives in
 * arbitrary chunks, so main knows a session's folder without asking the
 * renderer. A sequence split across two chunks is completed from the next one.
 */
export class Osc7Tracker {
  private pending = '';
  private current: string | null = null;

  /** The folder from the last complete report, or null if none was seen. */
  get cwd(): string | null {
    return this.current;
  }

  push(data: string): void {
    let text = this.pending + data;
    this.pending = '';
    for (;;) {
      const start = text.indexOf(OSC7_START);
      if (start === -1) {
        this.keepPartialStart(text);
        return;
      }
      const bodyStart = start + OSC7_START.length;
      const bel = text.indexOf('\x07', bodyStart);
      const st = text.indexOf('\x1b\\', bodyStart);
      const end = bel === -1 ? st : st === -1 ? bel : Math.min(bel, st);
      if (end === -1) {
        const rest = text.slice(start);
        if (rest.length <= MAX_PENDING) this.pending = rest;
        return;
      }
      const parsed = parseOsc7(text.slice(bodyStart, end));
      if (parsed) this.current = parsed.path;
      text = text.slice(end + 1);
    }
  }

  /** Keeps the end of `text` when it could be the first bytes of a sequence start. */
  private keepPartialStart(text: string): void {
    for (let length = Math.min(OSC7_START.length - 1, text.length); length > 0; length--) {
      if (text.endsWith(OSC7_START.slice(0, length))) {
        this.pending = text.slice(text.length - length);
        return;
      }
    }
  }
}
