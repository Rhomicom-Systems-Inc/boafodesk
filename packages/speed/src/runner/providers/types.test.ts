import { describe, expect, it } from 'vitest';
import { cleanIp, ipFromHostPort } from './types';

describe('cleanIp', () => {
  it('keeps IPv4 and lowercases IPv6', () => {
    expect(cleanIp(' 203.0.113.7\n')).toBe('203.0.113.7');
    expect(cleanIp('2001:DB8::1')).toBe('2001:db8::1');
    expect(cleanIp('::ffff:192.0.2.1')).toBe('::ffff:192.0.2.1');
  });

  it('refuses text that is not an address', () => {
    expect(cleanIp('256.1.1.1')).toBeNull();
    expect(cleanIp('1.2.3')).toBeNull();
    expect(cleanIp('example.com')).toBeNull();
    expect(cleanIp('<b>1.2.3.4</b>')).toBeNull();
    expect(cleanIp('1:'.repeat(30))).toBeNull();
    expect(cleanIp('')).toBeNull();
    expect(cleanIp(null)).toBeNull();
    expect(cleanIp(undefined)).toBeNull();
  });
});

describe('ipFromHostPort', () => {
  it('drops the port from IPv4 and bracketed IPv6', () => {
    expect(ipFromHostPort('203.0.113.7:53212')).toBe('203.0.113.7');
    expect(ipFromHostPort('[2001:db8::1]:443')).toBe('2001:db8::1');
    expect(ipFromHostPort('[2001:db8::1]')).toBe('2001:db8::1');
  });

  it('returns a bare address as it is and refuses junk', () => {
    expect(ipFromHostPort('203.0.113.7')).toBe('203.0.113.7');
    expect(ipFromHostPort('2001:db8::1')).toBe('2001:db8::1');
    expect(ipFromHostPort('host.example:80')).toBeNull();
    expect(ipFromHostPort('[nope]:1')).toBeNull();
    expect(ipFromHostPort(undefined)).toBeNull();
  });
});
