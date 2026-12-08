import { describe, expect, it } from 'vitest';
import {
  broadcastOf,
  formatIpv4,
  isForbidden,
  isPrivate,
  maskPrefix,
  parseIpv4,
  subnetOf,
} from './ipv4';
import { cleanText } from './text';

describe('ipv4', () => {
  it('parses canonical addresses only', () => {
    expect(parseIpv4('192.168.1.10')).toBe(0xc0a8010a);
    expect(parseIpv4('0.0.0.0')).toBe(0);
    expect(parseIpv4('255.255.255.255')).toBe(0xffffffff);
    for (const bad of [
      '1.2.3',
      '1.2.3.4.5',
      '01.2.3.4',
      '256.1.1.1',
      '1.2.3.-1',
      ' 1.2.3.4',
      '1.2.3.4 ',
      '',
    ]) {
      expect(parseIpv4(bad)).toBeNull();
    }
  });

  it('formats and round-trips', () => {
    expect(formatIpv4(0xc0a8010a)).toBe('192.168.1.10');
    expect(formatIpv4(0xffffffff)).toBe('255.255.255.255');
  });

  it('reads netmasks and computes subnets', () => {
    expect(maskPrefix('255.255.255.0')).toBe(24);
    expect(maskPrefix('255.255.0.0')).toBe(16);
    expect(maskPrefix('255.255.255.255')).toBe(32);
    expect(maskPrefix('0.0.0.0')).toBe(0);
    expect(maskPrefix('255.0.255.0')).toBeNull();
    const subnet = subnetOf(parseIpv4('10.1.2.3') as number, 20);
    expect(formatIpv4(subnet.network)).toBe('10.1.0.0');
    expect(formatIpv4(broadcastOf(subnet))).toBe('10.1.15.255');
  });

  it('classifies ranges', () => {
    const at = (text: string): number => parseIpv4(text) as number;
    expect(isPrivate(at('100.64.0.1'))).toBe(true);
    expect(isPrivate(at('172.31.255.1'))).toBe(true);
    expect(isPrivate(at('172.32.0.1'))).toBe(false);
    expect(isForbidden(at('0.1.2.3'))).toBe(true);
    expect(isForbidden(at('224.0.0.251'))).toBe(true);
    expect(isForbidden(at('240.0.0.1'))).toBe(true);
    expect(isForbidden(at('255.255.255.255'))).toBe(true);
    expect(isForbidden(at('223.255.255.255'))).toBe(false);
  });
});

describe('cleanText', () => {
  it('removes controls and bidi overrides, trims and caps', () => {
    expect(cleanText('  printer\u0000\u001b[31m\u202e  ', 64)).toBe('printer[31m');
    expect(cleanText('\u0007\u0085', 64)).toBeNull();
    expect(cleanText('abcdef', 3)).toBe('abc');
    expect(cleanText('Büro-PC', 64)).toBe('Büro-PC');
  });
});
