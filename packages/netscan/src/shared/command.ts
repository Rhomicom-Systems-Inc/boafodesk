import { execFile } from 'node:child_process';
import { access, constants } from 'node:fs/promises';
import { win32 } from 'node:path';

/** How a program ended. code is null when it was killed (timeout or cancel). */
export interface CommandOutput {
  readonly code: number | null;
  readonly stdout: string;
}

export interface CommandOptions {
  readonly timeoutMs: number;
  readonly signal?: AbortSignal;
}

/**
 * Runs a program with a fixed argument list, never through a shell. Resolves
 * with the exit code and output whatever the exit code is; rejects only when
 * the program could not start (error.code ENOENT, EACCES and so on) or was
 * cancelled through the signal (AbortError).
 */
export type CommandRunner = (
  file: string,
  args: readonly string[],
  options: CommandOptions,
) => Promise<CommandOutput>;

const MAX_BUFFER = 1024 * 1024;

/** The real runner. LC_ALL=C keeps macOS and Linux tools in a fixed, parseable form. */
export const runCommand: CommandRunner = (file, args, options) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      {
        env:
          process.platform === 'win32' ? process.env : { ...process.env, LC_ALL: 'C', LANG: 'C' },
        timeout: options.timeoutMs,
        maxBuffer: MAX_BUFFER,
        windowsHide: true,
        encoding: 'utf8',
        signal: options.signal,
      },
      (error, stdout) => {
        if (!error) {
          resolve({ code: 0, stdout: String(stdout) });
          return;
        }
        if (error.name === 'AbortError') {
          reject(error);
          return;
        }
        // A number means the program ran and exited with it; a string is a spawn error.
        if (typeof error.code === 'number') {
          resolve({ code: error.code, stdout: String(stdout) });
          return;
        }
        if (error.killed || error.signal) {
          resolve({ code: null, stdout: String(stdout) });
          return;
        }
        reject(error);
      },
    );
  });

/** Windows system folder, from SystemRoot, else the usual place. */
export function windowsSystem32(env: NodeJS.ProcessEnv = process.env): string {
  const root = env['SystemRoot'] ?? env['windir'] ?? 'C:\\Windows';
  return win32.join(root, 'System32');
}

/** The first of the paths that exists and can be run, or null. */
export async function firstExecutable(paths: readonly string[]): Promise<string | null> {
  for (const path of paths) {
    try {
      await access(path, process.platform === 'win32' ? constants.F_OK : constants.X_OK);
      return path;
    } catch {
      // Not there or not runnable: try the next one.
    }
  }
  return null;
}
