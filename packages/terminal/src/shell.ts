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

export interface ShellEntry {
  /** Stable id stored in tab state: "default", "zsh", "bash", "fish", "pwsh", "powershell", "cmd" or "wsl:<distribution>". */
  readonly id: string;
  readonly name: string;
  readonly command: ShellCommand;
}

export interface ShellProbe {
  isExecutable(path: string): boolean;
  /** The text of /etc/shells, or null if it cannot be read. */
  readEtcShells(): string | null;
  /** Raw output of `wsl.exe -l -q`, or null if WSL is not installed or the call failed. */
  listWsl(): Promise<Uint8Array | null>;
}

const WSL_PREFIX = 'wsl:';
const POSIX_SHELLS = ['zsh', 'bash', 'fish'] as const;
const POSIX_SEARCH_DIRS = [
  '/bin',
  '/usr/bin',
  '/usr/local/bin',
  '/opt/homebrew/bin',
  '/run/current-system/sw/bin',
];

export function isWslShellId(id: string): boolean {
  return id.startsWith(WSL_PREFIX);
}

function hasControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index++) {
    if (text.charCodeAt(index) < 32) return true;
  }
  return false;
}

function envValue(env: Env, name: string): string | undefined {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(env)) {
    if (key.toLowerCase() === wanted) return value;
  }
  return undefined;
}

/** Absolute shell paths listed in the text of /etc/shells. */
export function parseEtcShells(text: string): string[] {
  const paths: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    const entry = line.trim();
    if (entry && !entry.startsWith('#') && posix.isAbsolute(entry)) paths.push(entry);
  }
  return paths;
}

function findPosixShell(
  name: string,
  listed: readonly string[],
  isExecutable: (path: string) => boolean,
): string | null {
  for (const path of listed) {
    if (posix.basename(path) === name && isExecutable(path)) return path;
  }
  for (const dir of POSIX_SEARCH_DIRS) {
    const path = posix.join(dir, name);
    if (isExecutable(path)) return path;
  }
  return null;
}

function findOnWindowsPath(exe: string, env: Env, isExecutable: (path: string) => boolean) {
  for (const dir of (envValue(env, 'Path') ?? '').split(';')) {
    if (!dir) continue;
    const candidate = win32.join(dir, exe);
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

/**
 * Maps a shell id from pty:shells to the command that starts it, or null if
 * this machine has no such shell. "default" is not handled here: use
 * resolveShell. For a WSL distribution, `cwd` becomes `--cd`, so the shell
 * starts in that folder inside the distribution.
 */
export function commandForShell(
  id: string,
  platform: NodeJS.Platform,
  env: Env,
  isExecutable: (path: string) => boolean,
  etcShells: readonly string[] = [],
  cwd?: string,
): ShellCommand | null {
  if (platform === 'win32') {
    if (isWslShellId(id)) {
      const distro = id.slice(WSL_PREFIX.length);
      if (!distro || distro.startsWith('-') || hasControlCharacter(distro)) return null;
      return { file: 'wsl.exe', args: ['-d', distro, ...(cwd ? ['--cd', cwd] : [])] };
    }
    const root = envValue(env, 'SystemRoot') ?? 'C:\\Windows';
    switch (id) {
      case 'pwsh': {
        const onPath = findOnWindowsPath('pwsh.exe', env, isExecutable);
        const fixed = win32.join(
          envValue(env, 'ProgramFiles') ?? 'C:\\Program Files',
          'PowerShell',
          '7',
          'pwsh.exe',
        );
        const file = onPath ?? (isExecutable(fixed) ? fixed : null);
        return file ? { file, args: ['-NoLogo'] } : null;
      }
      case 'powershell': {
        const file = win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
        return isExecutable(file) ? { file, args: ['-NoLogo'] } : null;
      }
      case 'cmd': {
        const file = envValue(env, 'ComSpec') ?? win32.join(root, 'System32', 'cmd.exe');
        return isExecutable(file) ? { file, args: [] } : null;
      }
      default:
        return null;
    }
  }
  if (!(POSIX_SHELLS as readonly string[]).includes(id)) return null;
  const file = findPosixShell(id, etcShells, isExecutable);
  if (!file) return null;
  return { file, args: platform === 'darwin' ? ['-l'] : [] };
}

/**
 * The names of WSL distributions in the output of `wsl.exe -l -q`. wsl.exe
 * writes UTF-16LE with NUL bytes, usually after a byte order mark, and the
 * Docker Desktop helper distributions are not shells a user wants.
 */
export function parseWslList(output: Uint8Array): string[] {
  let text: string;
  const buffer = Buffer.from(output);
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    text = buffer.subarray(2).toString('utf16le');
  } else if (buffer.includes(0)) {
    text = buffer.toString('utf16le');
  } else {
    text = buffer.toString('utf8');
  }
  const names: string[] = [];
  for (const line of text.replaceAll('\ufeff', '').replaceAll('\0', '').split(/\r?\n/)) {
    const name = line.replace(/\s*\(default\)\s*$/i, '').trim();
    if (!name || name.toLowerCase().startsWith('docker-desktop')) continue;
    if (!names.includes(name)) names.push(name);
  }
  return names;
}

/** The shells this machine offers: the default first, then the others found. */
export async function detectShells(
  platform: NodeJS.Platform,
  env: Env,
  probe: ShellProbe,
): Promise<ShellEntry[]> {
  const fallback = resolveShell(platform, env, probe.isExecutable);
  const shells: ShellEntry[] = [
    {
      id: 'default',
      name: `Default shell (${(platform === 'win32' ? win32 : posix).basename(fallback.file)})`,
      command: fallback,
    },
  ];
  if (platform === 'win32') {
    const known: [string, string][] = [
      ['pwsh', 'PowerShell'],
      ['powershell', 'Windows PowerShell'],
      ['cmd', 'Command Prompt'],
    ];
    for (const [id, name] of known) {
      const command = commandForShell(id, platform, env, probe.isExecutable);
      if (command) shells.push({ id, name, command });
    }
    const listed = await probe.listWsl();
    for (const distro of listed ? parseWslList(listed) : []) {
      const id = WSL_PREFIX + distro;
      const command = commandForShell(id, platform, env, probe.isExecutable);
      if (command) shells.push({ id, name: `${distro} (WSL)`, command });
    }
    return shells;
  }
  const etcText = probe.readEtcShells();
  const etcShells = etcText ? parseEtcShells(etcText) : [];
  for (const id of POSIX_SHELLS) {
    const command = commandForShell(id, platform, env, probe.isExecutable, etcShells);
    if (command) shells.push({ id, name: id, command });
  }
  return shells;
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
