import { describe, expect, it } from 'vitest';
import { localTargetKind } from './local-target';

describe('localTargetKind', () => {
  it.each([
    ['http://localhost:3000/x', 'loopback'],
    ['http://api.localhost/x', 'loopback'],
    ['http://127.0.0.1/x', 'loopback'],
    ['http://[::1]:8080/x', 'loopback'],
    ['http://0x7f.1/x', 'loopback'],
    ['http://2130706433/x', 'loopback'],
    ['http://[::ffff:127.0.0.1]/x', 'loopback'],
    ['http://10.1.2.3/x', 'private'],
    ['http://172.16.0.1/x', 'private'],
    ['http://172.31.255.1/x', 'private'],
    ['http://192.168.1.1/x', 'private'],
    ['http://[fd12:3456::1]/x', 'private'],
    ['http://169.254.169.254/latest', 'link-local'],
    ['http://[fe80::1]/x', 'link-local'],
  ])('%s is %s', (url, kind) => {
    expect(localTargetKind(url)).toBe(kind);
  });

  it.each([
    'https://api.example.com/x',
    'http://172.32.0.1/x',
    'http://8.8.8.8/x',
    'not a url',
    '/relative',
  ])('%s is not local', (url) => {
    expect(localTargetKind(url)).toBeNull();
  });
});
