import { describe, expect, it } from 'vitest';
import { foregroundOf, programName } from './foreground';

describe('programName', () => {
  it('drops the folder, the login dash and .exe', () => {
    expect(programName('/bin/zsh')).toBe('zsh');
    expect(programName('-zsh')).toBe('zsh');
    expect(programName('C:\\Program Files\\PowerShell\\7\\pwsh.exe')).toBe('pwsh');
  });
});

describe('foregroundOf', () => {
  it('is not busy while the shell itself is in front', () => {
    expect(foregroundOf('zsh', '/bin/zsh', 'darwin')).toEqual({ busy: false, name: 'zsh' });
    expect(foregroundOf('/bin/bash', '/bin/bash', 'linux')).toEqual({ busy: false, name: 'bash' });
  });

  it('is busy while another program runs', () => {
    expect(foregroundOf('vim', '/bin/zsh', 'darwin')).toEqual({ busy: true, name: 'vim' });
    expect(foregroundOf('sleep', '/bin/bash', 'linux')).toEqual({ busy: true, name: 'sleep' });
  });

  it('cannot tell on Windows or without a name', () => {
    expect(foregroundOf('vim.exe', 'pwsh.exe', 'win32')).toEqual({ busy: false, name: null });
    expect(foregroundOf(undefined, '/bin/zsh', 'darwin')).toEqual({ busy: false, name: null });
    expect(foregroundOf('', '/bin/zsh', 'linux')).toEqual({ busy: false, name: null });
  });
});
