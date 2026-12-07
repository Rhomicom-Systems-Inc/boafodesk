import { posix, win32 } from 'node:path';

export interface ShellCommand {
  readonly file: string;
  readonly args: readonly string[];
}

type Env = Readonly<Record<string, string | undefined>>;

/**
 * Picks the default shell. macOS and Linux use $SHELL when it is an absolute
 * path to an executable. Windows prefers PowerShell 7 (pwsh) on PATH, then
 * Windows PowerShell.
 */
export function resolveShell(
  platform: NodeJS.Platform,
  env: Env,
  isExecutable: (path: string) => boolean,
): ShellCommand {
  if (platform === 'win32') {
    const path = env['Path'] ?? env['PATH'] ?? '';
    for (const dir of path.split(';')) {
      if (!dir) continue;
      const candidate = win32.join(dir, 'pwsh.exe');
      if (isExecutable(candidate)) return { file: candidate, args: ['-NoLogo'] };
    }
    return { file: 'powershell.exe', args: ['-NoLogo'] };
  }
  const loginArgs = platform === 'darwin' ? ['-l'] : [];
  const shell = env['SHELL'];
  if (shell && posix.isAbsolute(shell) && isExecutable(shell))
    return { file: shell, args: loginArgs };
  const fallbacks = platform === 'darwin' ? ['/bin/zsh', '/bin/bash'] : ['/bin/bash'];
  for (const candidate of fallbacks) {
    if (isExecutable(candidate)) return { file: candidate, args: loginArgs };
  }
  return { file: '/bin/sh', args: [] };
}

/** Variables that configure Electron or Node for this app and must not leak into shells. */
const BLOCKED_ENV = [/^ELECTRON_/i, /^NODE_OPTIONS$/i, /^NODE_CHANNEL_/i];

/**
 * The environment for a new shell: the user's own environment as main
 * received it, minus variables that configure this app's runtime. Renderers
 * cannot add to it.
 */
export function buildShellEnv(env: Env): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if (BLOCKED_ENV.some((re) => re.test(key))) continue;
    result[key] = value;
  }
  result['TERM'] = 'xterm-256color';
  result['COLORTERM'] = 'truecolor';
  return result;
}
