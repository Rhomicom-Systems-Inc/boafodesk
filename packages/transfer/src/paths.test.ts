import { describe, expect, it } from 'vitest';
import type { RemoteEntry } from '@kentedesk/contracts';
import {
  formatSize,
  isValidEntryName,
  joinRemotePath,
  normalizeRemotePath,
  parentRemotePath,
  remoteBaseName,
  resolveTypedPath,
  sortEntries,
} from './paths';

describe('normalizeRemotePath', () => {
  it.each([
    ['', '.'],
    ['.', '.'],
    ['/', '/'],
    ['//', '/'],
    ['/a/b/', '/a/b'],
    ['/a//b/./c', '/a/b/c'],
    ['/a/b/../c', '/a/c'],
    ['/..', '/'],
    ['/a/../../b', '/b'],
    ['a/b/..', 'a'],
    ['a/..', '.'],
    ['../a', '../a'],
    ['a/../..', '..'],
    ['/home/me/my dir', '/home/me/my dir'],
  ])('%j becomes %j', (input, expected) => {
    expect(normalizeRemotePath(input)).toBe(expected);
  });
});

describe('joinRemotePath', () => {
  it('joins a name to a folder', () => {
    expect(joinRemotePath('/srv', 'app')).toBe('/srv/app');
    expect(joinRemotePath('/', 'etc')).toBe('/etc');
    expect(joinRemotePath('/srv/', 'a/b')).toBe('/srv/a/b');
  });

  it('lets an absolute name win and resolves dots', () => {
    expect(joinRemotePath('/srv', '/etc/')).toBe('/etc');
    expect(joinRemotePath('/srv/app', '..')).toBe('/srv');
  });
});

describe('parentRemotePath', () => {
  it.each([
    ['/a/b', '/a'],
    ['/a', '/'],
    ['/', '/'],
    ['/a/b/', '/a'],
    ['a', '.'],
    ['.', '..'],
  ])('parent of %j is %j', (input, expected) => {
    expect(parentRemotePath(input)).toBe(expected);
  });
});

describe('remoteBaseName', () => {
  it('returns the last part', () => {
    expect(remoteBaseName('/a/b.txt')).toBe('b.txt');
    expect(remoteBaseName('/a/b/')).toBe('b');
    expect(remoteBaseName('/')).toBe('/');
  });
});

describe('resolveTypedPath', () => {
  it('resolves relative and absolute text', () => {
    expect(resolveTypedPath('/srv', 'app/logs')).toBe('/srv/app/logs');
    expect(resolveTypedPath('/srv', ' /var//log ')).toBe('/var/log');
    expect(resolveTypedPath('/srv', '   ')).toBe('/srv');
  });
});

describe('isValidEntryName', () => {
  it('rejects empty names, dots and separators', () => {
    expect(isValidEntryName('notes.txt')).toBe(true);
    for (const name of ['', '.', '..', 'a/b', 'a\0b']) expect(isValidEntryName(name)).toBe(false);
  });
});

describe('sortEntries', () => {
  const entry = (name: string, type: RemoteEntry['type']): RemoteEntry => ({
    name,
    type,
    size: 0,
    mtimeMs: 0,
    mode: 0o644,
  });

  it('puts folders first and ignores case', () => {
    const sorted = sortEntries([
      entry('b.txt', 'file'),
      entry('Zeta', 'directory'),
      entry('A.txt', 'file'),
      entry('alpha', 'directory'),
    ]);
    expect(sorted.map((item) => item.name)).toEqual(['alpha', 'Zeta', 'A.txt', 'b.txt']);
  });
});

describe('formatSize', () => {
  it.each([
    [0, '0 B'],
    [1023, '1023 B'],
    [1024, '1.0 KB'],
    [1536, '1.5 KB'],
    [10 * 1024 * 1024, '10 MB'],
  ])('%d is %s', (bytes, text) => {
    expect(formatSize(bytes)).toBe(text);
  });
});
