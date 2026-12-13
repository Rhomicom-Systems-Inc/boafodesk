/** The longest command `remoteCdCommand` returns, so it fits in one terminal input line. */
export const MAX_CD_COMMAND_LENGTH = 4000;

/**
 * Characters that make a folder unsafe to type into a shell, even single-quoted:
 * - C0 controls, DEL and C1 controls, so no newline, carriage return or ESC
 *   can end the line or start a terminal sequence,
 * - the Unicode line and paragraph separators,
 * - backslash, which escapes a quote inside single quotes in fish,
 * - "!", which csh and tcsh expand from history even inside single quotes,
 * - the curly single quotes, which PowerShell treats as single quotes.
 */
// eslint-disable-next-line no-control-regex
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\\!\u2018-\u201b]/;

/**
 * The line that changes a remote POSIX shell into `folder`, ending in a
 * carriage return as if typed, or null when the folder is not safe to send.
 *
 * `folder` comes from the remote shell's OSC 7 report, which anything printed
 * to the terminal can fake, so it is untrusted. The folder is wrapped in single
 * quotes, inside which POSIX shells give no character a special meaning, and
 * each embedded single quote becomes '\'' (close, escaped quote, reopen).
 * Only absolute paths are accepted: they cannot start with "-" and be read as
 * an option.
 */
export function remoteCdCommand(folder: string): string | null {
  if (typeof folder !== 'string' || !folder.startsWith('/')) return null;
  if (UNSAFE.test(folder)) return null;
  const command = `cd '${folder.replaceAll("'", "'\\''")}'\r`;
  return command.length <= MAX_CD_COMMAND_LENGTH ? command : null;
}
