import { execFile } from 'node:child_process';
import { readlink } from 'node:fs/promises';

/** The folder from `lsof -a -p <pid> -d cwd -Fn` output, or null. */
export function parseLsofCwd(output: string): string | null {
  for (const line of output.split('\n')) {
    if (line.startsWith('n') && line.length > 1) return line.slice(1);
  }
  return null;
}

function run(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: 2000, windowsHide: true }, (error, stdout) => {
      if (error) reject(error);
      else resolve(stdout);
    });
  });
}

/**
 * The working folder of a process. Linux reads /proc, macOS asks lsof.
 * Windows has no cheap way, so it returns null and relies on OSC 7.
 */
export async function processCwd(pid: number, platform: NodeJS.Platform): Promise<string | null> {
  try {
    if (platform === 'linux') return await readlink(`/proc/${pid}/cwd`);
    if (platform === 'darwin') {
      return parseLsofCwd(await run('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn']));
    }
  } catch {
    // The process is gone or lsof is missing; the caller uses another source.
  }
  return null;
}
