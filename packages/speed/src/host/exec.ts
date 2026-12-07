import { execFile } from 'node:child_process';

/**
 * Runs a program with a fixed argument list and resolves with its standard
 * output. Never goes through a shell, so values taken from command output
 * (an interface name, a gateway address) cannot inject anything. Rejects with
 * a CommandError when the program fails to start or exits with an error.
 */
export type CommandRunner = (file: string, args: readonly string[]) => Promise<string>;

export class CommandError extends Error {
  constructor(
    message: string,
    /** What the program wrote to standard error, for telling "no route" apart from a failure. */
    readonly stderr: string,
  ) {
    super(message);
    this.name = 'CommandError';
  }
}

const TIMEOUT_MS = 5_000;
const MAX_BUFFER = 1024 * 1024;

/** The real runner. LC_ALL=C keeps the output of system tools in a fixed, parseable form. */
export const execCommand: CommandRunner = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      [...args],
      {
        env: { ...process.env, LC_ALL: 'C' },
        timeout: TIMEOUT_MS,
        maxBuffer: MAX_BUFFER,
        windowsHide: true,
        encoding: 'utf8',
      },
      (error, stdout, stderr) => {
        if (error) {
          reject(new CommandError(`${file} failed: ${error.message}`, String(stderr)));
          return;
        }
        resolve(String(stdout));
      },
    );
  });
