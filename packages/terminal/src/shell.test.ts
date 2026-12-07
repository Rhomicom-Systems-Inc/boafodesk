import { describe, expect, it } from 'vitest';
import { buildShellEnv, resolveShell } from './shell';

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
