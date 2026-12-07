import { describe, expect, it } from 'vitest';
import {
  isLocalRoot,
  joinLocal,
  localBaseName,
  parentLocal,
  resolveTypedLocal,
} from './local-paths';

describe('local paths on POSIX', () => {
  it('joins, goes up and stops at the root', () => {
    expect(joinLocal('/home/me', 'a.txt', 'darwin')).toBe('/home/me/a.txt');
    expect(joinLocal('/', 'etc', 'linux')).toBe('/etc');
    expect(parentLocal('/home/me/', 'linux')).toBe('/home');
    expect(parentLocal('/home', 'linux')).toBe('/');
    expect(parentLocal('/', 'linux')).toBe('/');
    expect(isLocalRoot('/', 'linux')).toBe(true);
    expect(localBaseName('/home/me/a.txt', 'linux')).toBe('a.txt');
  });

  it('resolves typed text', () => {
    expect(resolveTypedLocal('/home', 'me', 'linux')).toBe('/home/me');
    expect(resolveTypedLocal('/home/me', '..', 'linux')).toBe('/home');
    expect(resolveTypedLocal('/home', '/tmp/', 'linux')).toBe('/tmp');
    expect(resolveTypedLocal('/home', '  ', 'linux')).toBe('/home');
  });
});

describe('local paths on Windows', () => {
  it('uses backslashes and drive roots', () => {
    expect(joinLocal('C:\\Users', 'me', 'win32')).toBe('C:\\Users\\me');
    expect(joinLocal('C:\\', 'Users', 'win32')).toBe('C:\\Users');
    expect(parentLocal('C:\\Users\\me', 'win32')).toBe('C:\\Users');
    expect(parentLocal('C:\\Users', 'win32')).toBe('C:\\');
    expect(parentLocal('C:\\', 'win32')).toBe('C:\\');
    expect(isLocalRoot('D:\\', 'win32')).toBe(true);
    expect(resolveTypedLocal('C:\\Users', 'D:\\data\\', 'win32')).toBe('D:\\data');
  });

  it('keeps network shares at their share root', () => {
    expect(parentLocal('\\\\server\\share\\docs', 'win32')).toBe('\\\\server\\share');
    expect(parentLocal('\\\\server\\share', 'win32')).toBe('\\\\server\\share');
    expect(localBaseName('C:\\Users\\me\\a.txt', 'win32')).toBe('a.txt');
  });
});
