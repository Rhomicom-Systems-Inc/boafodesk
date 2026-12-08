import { describe, expect, it } from 'vitest';
import { formatIpv4, parseIpv4, subnetOf } from '../shared/ipv4';
import { checkTarget, classifyScope, expandRanges, parseTarget } from './targets';

const ip = (text: string): number => parseIpv4(text) as number;
const addresses = (text: string): string[] => {
  const parsed = parseTarget(text);
  if (!parsed.ok) throw new Error(parsed.error);
  return expandRanges(parsed.ranges).map(formatIpv4);
};

describe('parseTarget', () => {
  it('reads single addresses, ranges, short ranges and CIDRs', () => {
    expect(addresses('10.0.0.5')).toEqual(['10.0.0.5']);
    expect(addresses('10.0.0.5-10.0.0.7')).toEqual(['10.0.0.5', '10.0.0.6', '10.0.0.7']);
    expect(addresses('10.0.0.5-7')).toEqual(['10.0.0.5', '10.0.0.6', '10.0.0.7']);
    expect(addresses('10.0.0.0/30')).toEqual(['10.0.0.0', '10.0.0.1', '10.0.0.2', '10.0.0.3']);
    expect(addresses('10.0.0.9/32')).toEqual(['10.0.0.9']);
  });

  it('reads short ranges above 128.0.0.0', () => {
    expect(addresses('192.168.1.10-12')).toEqual(['192.168.1.10', '192.168.1.11', '192.168.1.12']);
    expect(addresses('203.0.113.254-255')).toEqual(['203.0.113.254', '203.0.113.255']);
  });

  it('skips network and broadcast addresses of a /24 or larger', () => {
    const list = addresses('192.168.1.77/24');
    expect(list).toHaveLength(254);
    expect(list[0]).toBe('192.168.1.1');
    expect(list.at(-1)).toBe('192.168.1.254');
    const wide = parseTarget('10.20.0.0/16');
    expect(wide.ok && wide.count).toBe(65_534);
  });

  it('splits on commas and spaces and counts overlaps once', () => {
    const parsed = parseTarget(' 10.0.0.1, 10.0.0.2\n10.0.0.1-3 ,, 10.0.0.3 ');
    expect(parsed).toEqual({
      ok: true,
      ranges: [{ start: ip('10.0.0.1'), end: ip('10.0.0.3') }],
      count: 3,
    });
    expect(addresses('10.0.0.9 10.0.0.1')).toEqual(['10.0.0.1', '10.0.0.9']);
  });

  it('refuses malformed input with a message', () => {
    for (const bad of [
      '',
      '  , ',
      'example.com',
      '10.0.0',
      '10.0.0.1/33',
      '10.0.0.1/',
      '010.0.0.1',
      '10.0.0.9-3',
      '10.0.0.1-10.0.0.0',
      '10.0.0.1-256',
      '10.0.0.1--2',
      '1.2.3.4/8/8',
    ]) {
      const parsed = parseTarget(bad);
      expect(parsed.ok, bad).toBe(false);
    }
  });

  it('refuses multicast, 0/8, 240/4 and the limited broadcast', () => {
    for (const bad of [
      '224.0.0.251',
      '0.0.0.0',
      '0.1.2.3/24',
      '240.0.0.1',
      '255.255.255.255',
      '223.255.255.250-224.0.0.2',
    ]) {
      const parsed = parseTarget(bad);
      expect(parsed.ok, bad).toBe(false);
      if (!parsed.ok) expect(parsed.error).toContain('multicast');
    }
  });

  it('refuses more than SCAN_MAX_ADDRESSES addresses without expanding them', () => {
    expect(parseTarget('10.0.0.0/15').ok).toBe(false);
    expect(parseTarget('1.0.0.0-200.0.0.0').ok).toBe(false);
    expect(parseTarget('10.0.0.0/16 10.1.0.0/16').ok).toBe(false);
    const exact = parseTarget('10.0.0.0-10.0.255.255');
    expect(exact.ok && exact.count).toBe(65_536);
  });

  it('keeps error messages short when the input is long', () => {
    const parsed = parseTarget('x'.repeat(4000));
    expect(!parsed.ok && parsed.error.length).toBeLessThan(120);
  });
});

describe('scope', () => {
  const local = [subnetOf(ip('192.168.1.10'), 24)];

  it('is local for loopback and local subnets', () => {
    expect(checkTarget('192.168.1.0/24, 127.0.0.1', local)).toEqual({
      error: null,
      addressCount: 255,
      scope: 'local',
    });
  });

  it('is private for other private ranges', () => {
    for (const target of ['10.0.0.1', '172.16.0.1', '100.64.1.1', '169.254.1.1', '192.168.2.1']) {
      expect(checkTarget(target, local).scope, target).toBe('private');
    }
  });

  it('is public when any address is public', () => {
    expect(checkTarget('192.168.1.1, 10.0.0.1, 8.8.8.8', local).scope).toBe('public');
    const parsed = parseTarget('172.15.255.250-172.16.0.5');
    expect(parsed.ok && classifyScope(parsed.ranges, local)).toBe('public');
  });

  it('reports errors with zero addresses', () => {
    expect(checkTarget('nope', local)).toMatchObject({ addressCount: 0, scope: 'local' });
    expect(checkTarget('nope', local).error).not.toBeNull();
  });
});
