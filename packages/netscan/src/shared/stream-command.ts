import { spawn } from 'node:child_process';

export interface StreamOptions {
  /** The program is killed after this long and the run resolves with code null. */
  readonly timeoutMs: number;
  readonly signal: AbortSignal;
  /** Called with each complete line of standard output, without its line ending. */
  readonly onLine: (line: string) => void;
}

/**
 * Runs a program with a fixed argument list, never through a shell, and
 * hands its output over line by line as it arrives. Resolves with the exit
 * code (null when killed by the time limit); rejects when the program could
 * not start (ENOENT and so on) or the signal aborted.
 */
export type StreamRunner = (
  file: string,
  args: readonly string[],
  options: StreamOptions,
) => Promise<{ code: number | null }>;

/** Longest line kept; anything after it on the same line is dropped. */
const MAX_LINE = 4096;

export const runStreaming: StreamRunner = (file, args, options) =>
  new Promise((resolve, reject) => {
    if (options.signal.aborted) {
      reject(options.signal.reason);
      return;
    }
    const child = spawn(file, [...args], {
      env: process.platform === 'win32' ? process.env : { ...process.env, LC_ALL: 'C', LANG: 'C' },
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    let buffer = '';
    let timedOut = false;
    let settled = false;
    const finish = (run: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal.removeEventListener('abort', onAbort);
      run();
    };
    const onAbort = (): void => {
      child.kill();
      finish(() => reject(options.signal.reason));
    };
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, options.timeoutMs);
    options.signal.addEventListener('abort', onAbort, { once: true });
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      let newline = buffer.indexOf('\n');
      while (newline !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        if (!settled) options.onLine(line.slice(0, MAX_LINE));
        newline = buffer.indexOf('\n');
      }
      if (buffer.length > MAX_LINE) buffer = buffer.slice(0, MAX_LINE);
    });
    child.once('error', (error) => finish(() => reject(error)));
    child.once('close', (code) => {
      if (buffer !== '' && !settled) options.onLine(buffer.replace(/\r$/, ''));
      finish(() => resolve({ code: timedOut ? null : code }));
    });
  });
