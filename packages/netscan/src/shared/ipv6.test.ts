import { describe, expect, it } from 'vitest';
import { addressInWord, canonicalAddress, formatIpv6, ipv6PrefixMask, parseIpv6 } from './ipv6';

describe('parseIpv6 and formatIpv6', () => {
  it.each([
    ['::', '::'],
    ['::1', '::1'],
    ['2001:DB8:0:0:0:0:0:1', '2001:db8::1'],
    ['2001:db8:0:0:1:0:0:1', '2001:db8::1:0:0:1'],
    ['2001:0db8:0000:0000:0000:ff00:0042:8329', '2001:db8::ff00:42:8329'],
    ['2001:db8:0:1:1:1:1:1', '2001:db8:0:1:1:1:1:1'],
    ['fe80::', 'fe80::'],
    ['::ffff:192.0.2.1', '::ffff:c000:201'],
    ['1:2:3:4:5:6:7:8', '1:2:3:4:5:6:7:8'],
  ])('%s -> %s', (input, output) => {
    const value = parseIpv6(input);
    expect(value).not.toBeNull();
    expect(formatIpv6(value as bigint)).toBe(output);
  });

  it.each([
    '',
    ':',
    '1::2::3',
    '12345::',
    '1:2:3:4:5:6:7',
    '1:2:3:4:5:6:7:8:9',
    'fe80::1%en0',
    '[::1]',
    '::g',
    '1.2.3.4',
    '::1.2.3',
    '1:2:3:4:5:6:7::8',
  ])('rejects %s', (input) => {
    expect(parseIpv6(input)).toBeNull();
  });

  it('builds prefix masks', () => {
    expect(ipv6PrefixMask(0)).toBe(0n);
    expect(formatIpv6(ipv6PrefixMask(64))).toBe('ffff:ffff:ffff:ffff::');
    expect(formatIpv6(ipv6PrefixMask(128))).toBe('ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff');
  });

  it('canonicalizes either family', () => {
    expect(canonicalAddress('192.168.001.1')).toBeNull();
    expect(canonicalAddress('10.0.0.1')).toEqual({ address: '10.0.0.1', family: 4 });
    expect(canonicalAddress('2001:DB8::0:1')).toEqual({ address: '2001:db8::1', family: 6 });
    expect(canonicalAddress('example.com')).toBeNull();
  });
});

describe('addressInWord', () => {
  it('reads addresses wrapped in punctuation from command output', () => {
    expect(addressInWord('(192.0.2.1)')?.address).toBe('192.0.2.1');
    expect(addressInWord('[2001:db8::1]')?.address).toBe('2001:db8::1');
    expect(addressInWord('::1:')?.address).toBe('::1');
    expect(addressInWord('::1,')?.address).toBe('::1');
    expect(addressInWord('2001:db8::')?.address).toBe('2001:db8::');
    expect(addressInWord('2001:db8:::')?.address).toBe('2001:db8::');
    expect(addressInWord('fe80::1%en0')?.address).toBe('fe80::1');
    expect(addressInWord('192.0.2.1:')?.address).toBe('192.0.2.1');
  });

  it('ignores words that are not addresses', () => {
    expect(addressInWord('ms')).toBeNull();
    expect(addressInWord('*')).toBeNull();
    expect(addressInWord('TTL=64')).toBeNull();
  });
});
