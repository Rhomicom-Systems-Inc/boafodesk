import { describe, expect, it } from 'vitest';
import {
  buildShellEnv,
  commandForShell,
  detectShells,
  parseEtcShells,
  parseWslList,
  resolveShell,
  type ShellProbe,
} from './shell';

const only =
  (...paths: string[]) =>
  (path: string): boolean =>
    paths.includes(path);

describe('resolveShell', () => {
  it('uses $SHELL on macOS as a login shell', () => {
    expect(resolveShell('darwin', { SHELL: '/bin/zsh' }, only('/bin/zsh'))).toEqual({
      file: '/bin/zsh',
      args: ['-l'],
    });
  });

  it('ignores a relative or missing $SHELL on Linux', () => {
    expect(resolveShell('linux', { SHELL: 'zsh' }, only('/bin/bash'))).toEqual({
      file: '/bin/bash',
      args: [],
    });
    expect(resolveShell('linux', {}, only())).toEqual({ file: '/bin/sh', args: [] });
  });

  it('prefers pwsh on PATH on Windows', () => {
    const pwsh = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';
    expect(
      resolveShell('win32', { Path: 'C:\\Windows;C:\\Program Files\\PowerShell\\7' }, only(pwsh)),
    ).toEqual({ file: pwsh, args: ['-NoLogo'] });
  });

  it('falls back to Windows PowerShell', () => {
    expect(resolveShell('win32', { PATH: 'C:\\Windows' }, only())).toEqual({
      file: 'powershell.exe',
      args: ['-NoLogo'],
    });
  });
});

describe('buildShellEnv', () => {
  it('drops runtime variables and sets terminal variables', () => {
    const env = buildShellEnv({
      HOME: '/home/a',
      PATH: '/usr/bin',
      ELECTRON_RUN_AS_NODE: '1',
      NODE_OPTIONS: '--inspect',
      UNSET: undefined,
      TERM: 'dumb',
    });
    expect(env).toEqual({
      HOME: '/home/a',
      PATH: '/usr/bin',
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
    });
  });
});

const utf16 = (text: string, bom = true): Uint8Array =>
  Buffer.concat([bom ? Buffer.from([0xff, 0xfe]) : Buffer.alloc(0), Buffer.from(text, 'utf16le')]);

describe('parseWslList', () => {
  it('reads UTF-16LE output with a byte order mark and CRLF lines', () => {
    expect(parseWslList(utf16('Ubuntu\r\nDebian\r\n'))).toEqual(['Ubuntu', 'Debian']);
  });

  it('reads UTF-16LE output without a byte order mark', () => {
    expect(parseWslList(utf16('Ubuntu-22.04\r\n', false))).toEqual(['Ubuntu-22.04']);
  });

  it('reads plain UTF-8 output', () => {
    expect(parseWslList(Buffer.from('Ubuntu\nkali-linux\n'))).toEqual(['Ubuntu', 'kali-linux']);
  });

  it('skips Docker Desktop helper distributions, blanks and duplicates', () => {
    const text = 'docker-desktop\r\ndocker-desktop-data\r\n\r\nUbuntu (Default)\r\nUbuntu\r\n';
    expect(parseWslList(utf16(text))).toEqual(['Ubuntu']);
  });

  it('returns nothing for empty output', () => {
    expect(parseWslList(new Uint8Array())).toEqual([]);
    expect(parseWslList(utf16(''))).toEqual([]);
  });
});

describe('parseEtcShells', () => {
  it('keeps absolute paths and drops comments and blanks', () => {
    expect(parseEtcShells('# comment\n/bin/sh\n\n  /bin/zsh  \nnologin\n')).toEqual([
      '/bin/sh',
      '/bin/zsh',
    ]);
  });
});

describe('commandForShell', () => {
  it('finds a listed shell and uses login args on macOS', () => {
    expect(
      commandForShell('zsh', 'darwin', {}, only('/opt/x/zsh'), ['/bin/sh', '/opt/x/zsh']),
    ).toEqual({ file: '/opt/x/zsh', args: ['-l'] });
  });

  it('falls back to common folders and returns null when missing', () => {
    expect(commandForShell('fish', 'linux', {}, only('/usr/local/bin/fish'))).toEqual({
      file: '/usr/local/bin/fish',
      args: [],
    });
    expect(commandForShell('fish', 'linux', {}, only())).toBeNull();
    expect(commandForShell('powershell', 'linux', {}, only())).toBeNull();
  });

  it('maps Windows shells', () => {
    const ps = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
    const cmd = 'C:\\Windows\\System32\\cmd.exe';
    const env = { SystemRoot: 'C:\\Windows' };
    expect(commandForShell('powershell', 'win32', env, only(ps))).toEqual({
      file: ps,
      args: ['-NoLogo'],
    });
    expect(commandForShell('cmd', 'win32', env, only(cmd))).toEqual({ file: cmd, args: [] });
    expect(commandForShell('pwsh', 'win32', env, only())).toBeNull();
  });

  it('finds pwsh in Program Files when it is not on PATH', () => {
    const pwsh = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';
    expect(commandForShell('pwsh', 'win32', { Path: 'C:\\Windows' }, only(pwsh))).toEqual({
      file: pwsh,
      args: ['-NoLogo'],
    });
  });

  it('starts a WSL distribution, in a folder when given', () => {
    expect(commandForShell('wsl:Ubuntu', 'win32', {}, only())).toEqual({
      file: 'wsl.exe',
      args: ['-d', 'Ubuntu'],
    });
    expect(commandForShell('wsl:Ubuntu', 'win32', {}, only(), [], '/home/me')).toEqual({
      file: 'wsl.exe',
      args: ['-d', 'Ubuntu', '--cd', '/home/me'],
    });
  });

  it('rejects WSL names that could be read as options', () => {
    expect(commandForShell('wsl:--exec', 'win32', {}, only())).toBeNull();
    expect(commandForShell('wsl:', 'win32', {}, only())).toBeNull();
  });
});

describe('detectShells', () => {
  const probe = (over: Partial<ShellProbe>): ShellProbe => ({
    isExecutable: () => false,
    readEtcShells: () => null,
    listWsl: () => Promise.resolve(null),
    ...over,
  });

  it('lists the default, then zsh, bash and fish when present', async () => {
    const shells = await detectShells(
      'linux',
      { SHELL: '/bin/bash' },
      probe({
        isExecutable: only('/bin/bash', '/usr/bin/zsh'),
        readEtcShells: () => '/bin/sh\n/bin/bash\n/usr/bin/zsh\n',
      }),
    );
    expect(shells.map((s) => s.id)).toEqual(['default', 'zsh', 'bash']);
    expect(shells[0]?.name).toBe('Default shell (bash)');
  });

  it('lists Windows shells and WSL distributions', async () => {
    const ps = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
    const cmd = 'C:\\Windows\\System32\\cmd.exe';
    const shells = await detectShells(
      'win32',
      { SystemRoot: 'C:\\Windows', Path: 'C:\\Windows' },
      probe({
        isExecutable: only(ps, cmd),
        listWsl: () => Promise.resolve(utf16('Ubuntu\r\ndocker-desktop\r\n')),
      }),
    );
    expect(shells.map((s) => s.id)).toEqual(['default', 'powershell', 'cmd', 'wsl:Ubuntu']);
    expect(shells.at(-1)?.name).toBe('Ubuntu (WSL)');
  });
});
