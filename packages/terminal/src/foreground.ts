/** Longest program name passed on, as the pty:foreground contract allows. */
const MAX_NAME_LENGTH = 256;

/** A program's name without its folder, the dash of a login shell or a Windows extension. */
export function programName(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? '';
  return base.replace(/^-/, '').replace(/\.exe$/i, '');
}

/**
 * Whether a program other than the shell runs in a terminal's foreground.
 * `processName` is node-pty's `process`: the foreground program on macOS and
 * Linux. On Windows it only repeats the program that was started, so the
 * answer there is always "not busy".
 */
export function foregroundOf(
  processName: string | undefined,
  shellFile: string,
  platform: NodeJS.Platform,
): { busy: boolean; name: string | null } {
  if (platform === 'win32' || !processName) return { busy: false, name: null };
  const name = programName(processName).slice(0, MAX_NAME_LENGTH);
  if (!name) return { busy: false, name: null };
  return { busy: name !== programName(shellFile), name };
}
