import { describe, expect, it } from 'vitest';
import { formatHostTarget, parseQuickConnect } from './quick-connect';

describe('parseQuickConnect', () => {
  it.each([
    ['example.com', { host: 'example.com' }],
    ['  example.com  ', { host: 'example.com' }],
    ['alice@example.com', { host: 'example.com', username: 'alice' }],
    ['example.com:2222', { host: 'example.com', port: 2222 }],
    ['alice@example.com:2222', { host: 'example.com', port: 2222, username: 'alice' }],
    ['[::1]:22', { host: '::1', port: 22 }],
    ['[fe80::1]', { host: 'fe80::1' }],
    ['alice@[::1]:2222', { host: '::1', port: 2222, username: 'alice' }],
    ['::1', { host: '::1' }],
    ['ssh://alice@example.com:2200', { host: 'example.com', port: 2200, username: 'alice' }],
    ['SSH://example.com/', { host: 'example.com' }],
    ['my-alias', { host: 'my-alias' }],
    ['a@b@example.com', { host: 'example.com', username: 'a@b' }],
  ])('parses %s', (input, expected) => {
    expect(parseQuickConnect(input)).toEqual(expected);
  });

  it.each([
    '',
    '   ',
    '@host',
    'user@',
    'host:',
    'host:0',
    'host:65536',
    'host:abc',
    '[::1',
    '[::1]x',
    '[::1]:99999',
    '[example]',
    'two words',
    'ssh://',
    'host/path',
  ])('rejects %j', (input) => {
    expect(parseQuickConnect(input)).toBeNull();
  });
});

describe('formatHostTarget', () => {
  it('writes user, host and port', () => {
    expect(formatHostTarget({ host: 'h', port: 2, username: 'u' })).toBe('u@h:2');
    expect(formatHostTarget({ host: 'h' })).toBe('h');
  });

  it('brackets IPv6 hosts', () => {
    expect(formatHostTarget({ host: '::1', port: 22 })).toBe('[::1]:22');
  });
});
