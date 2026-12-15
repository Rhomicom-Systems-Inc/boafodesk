import { describe, expect, it } from 'vitest';
import { calculateSubnet, splitSubnet, SPLIT_LIMIT, type SubnetInfo } from './subnet-calc';

function info(text: string): SubnetInfo {
  const result = calculateSubnet(text);
  if (!result.ok) throw new Error(`${text}: ${result.error}`);
  return result.info;
}

describe('calculateSubnet', () => {
  const cases: {
    text: string;
    network: string;
    broadcast: string | null;
    first: string;
    last: string;
    count: bigint;
    mask?: string;
    wildcard?: string;
  }[] = [
    {
      text: '192.168.1.10/24',
      network: '192.168.1.0',
      broadcast: '192.168.1.255',
      first: '192.168.1.1',
      last: '192.168.1.254',
      count: 254n,
      mask: '255.255.255.0',
      wildcard: '0.0.0.255',
    },
    {
      text: '192.168.1.10 255.255.255.0',
      network: '192.168.1.0',
      broadcast: '192.168.1.255',
      first: '192.168.1.1',
      last: '192.168.1.254',
      count: 254n,
      mask: '255.255.255.0',
    },
    {
      text: '192.168.1.10/255.255.255.0',
      network: '192.168.1.0',
      broadcast: '192.168.1.255',
      first: '192.168.1.1',
      last: '192.168.1.254',
      count: 254n,
    },
    {
      text: '0.0.0.0/0',
      network: '0.0.0.0',
      broadcast: '255.255.255.255',
      first: '0.0.0.1',
      last: '255.255.255.254',
      count: 4294967294n,
      mask: '0.0.0.0',
      wildcard: '255.255.255.255',
    },
    {
      text: '10.1.2.3/8',
      network: '10.0.0.0',
      broadcast: '10.255.255.255',
      first: '10.0.0.1',
      last: '10.255.255.254',
      count: 16777214n,
      mask: '255.0.0.0',
    },
    {
      text: '10.0.0.5/30',
      network: '10.0.0.4',
      broadcast: '10.0.0.7',
      first: '10.0.0.5',
      last: '10.0.0.6',
      count: 2n,
      mask: '255.255.255.252',
      wildcard: '0.0.0.3',
    },
    {
      text: '10.0.0.5/31',
      network: '10.0.0.4',
      broadcast: '10.0.0.5',
      first: '10.0.0.4',
      last: '10.0.0.5',
      count: 2n,
      mask: '255.255.255.254',
    },
    {
      text: '10.0.0.5/32',
      network: '10.0.0.5',
      broadcast: '10.0.0.5',
      first: '10.0.0.5',
      last: '10.0.0.5',
      count: 1n,
      mask: '255.255.255.255',
      wildcard: '0.0.0.0',
    },
    {
      text: '2001:db8::1/64',
      network: '2001:db8::',
      broadcast: null,
      first: '2001:db8::',
      last: '2001:db8::ffff:ffff:ffff:ffff',
      count: 1n << 64n,
    },
    {
      text: '::/0',
      network: '::',
      broadcast: null,
      first: '::',
      last: 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
      count: 1n << 128n,
    },
    {
      text: '2001:db8::5/127',
      network: '2001:db8::4',
      broadcast: null,
      first: '2001:db8::4',
      last: '2001:db8::5',
      count: 2n,
    },
    {
      text: '2001:db8::5/128',
      network: '2001:db8::5',
      broadcast: null,
      first: '2001:db8::5',
      last: '2001:db8::5',
      count: 1n,
    },
  ];

  it.each(cases)('$text', (item) => {
    const result = info(item.text);
    expect(result.network).toBe(item.network);
    expect(result.broadcast).toBe(item.broadcast);
    expect(result.firstHost).toBe(item.first);
    expect(result.lastHost).toBe(item.last);
    expect(result.hostCount).toBe(item.count);
    if (item.mask !== undefined) expect(result.mask).toBe(item.mask);
    if (item.wildcard !== undefined) expect(result.wildcard).toBe(item.wildcard);
    expect(result.family).toBe(item.text.includes(':') ? 6 : 4);
  });

  it('has no mask or wildcard for IPv6', () => {
    const result = info('2001:db8::1/64');
    expect(result.mask).toBeNull();
    expect(result.wildcard).toBeNull();
    expect(result.prefix).toBe(64);
  });

  it('computes the network and says the address was normalized when host bits are set', () => {
    expect(info('192.168.1.10/24').normalized).toBe(true);
    expect(info('192.168.1.0/24').normalized).toBe(false);
    expect(info('2001:db8::1/64').normalized).toBe(true);
    expect(info('2001:db8::/64').normalized).toBe(false);
    expect(info('192.168.1.10/24').address).toBe('192.168.1.10');
  });

  it('accepts surrounding space', () => {
    expect(info('  10.0.0.1   255.0.0.0 ').prefix).toBe(8);
  });

  const errors: [string, string][] = [
    ['', 'subnetError.empty'],
    ['   ', 'subnetError.empty'],
    ['192.168.1.10', 'subnetError.noPrefix'],
    ['192.168.1.10/33', 'subnetError.prefixRange'],
    ['2001:db8::/129', 'subnetError.prefixRange'],
    ['192.168.1.10/abc', 'subnetError.badPrefix'],
    ['192.168.1.10/-1', 'subnetError.badPrefix'],
    ['300.1.1.1/24', 'subnetError.badAddress'],
    ['192.168.01.1/24', 'subnetError.badAddress'],
    ['192.168.1.10 255.0.255.0', 'subnetError.maskGaps'],
    ['192.168.1.10/255.0.255.0', 'subnetError.maskGaps'],
    ['192.168.1.10 255.255.255', 'subnetError.badMask'],
    ['2001:db8::1 255.255.0.0', 'subnetError.badPrefix'],
    ['1.2.3.4/24/5', 'subnetError.invalid'],
    ['1.2.3.4 24 5', 'subnetError.invalid'],
  ];
  it.each(errors)('rejects %j', (text, error) => {
    expect(calculateSubnet(text)).toEqual({ ok: false, error });
  });
});

describe('splitSubnet', () => {
  it('splits a /24 into four /26 subnets', () => {
    const result = splitSubnet(info('192.168.1.0/24'), 26);
    expect(result).toEqual({
      ok: true,
      split: {
        total: 4n,
        subnets: ['192.168.1.0/26', '192.168.1.64/26', '192.168.1.128/26', '192.168.1.192/26'],
      },
    });
  });

  it('starts at the network address when host bits were set', () => {
    const result = splitSubnet(info('192.168.1.77/24'), 25);
    expect(result).toMatchObject({
      ok: true,
      split: { total: 2n, subnets: ['192.168.1.0/25', '192.168.1.128/25'] },
    });
  });

  it('splits down to single addresses', () => {
    const result = splitSubnet(info('10.0.0.0/30'), 32);
    expect(result).toMatchObject({
      ok: true,
      split: { total: 4n, subnets: ['10.0.0.0/32', '10.0.0.1/32', '10.0.0.2/32', '10.0.0.3/32'] },
    });
  });

  it('lists the first 256 and counts all', () => {
    const result = splitSubnet(info('10.0.0.0/8'), 24);
    if (!result.ok) throw new Error(result.error);
    expect(result.split.total).toBe(65536n);
    expect(result.split.subnets).toHaveLength(SPLIT_LIMIT);
    expect(result.split.subnets[0]).toBe('10.0.0.0/24');
    expect(result.split.subnets[255]).toBe('10.0.255.0/24');
  });

  it('counts a huge IPv6 split without listing it all', () => {
    const result = splitSubnet(info('2001:db8::/32'), 64);
    if (!result.ok) throw new Error(result.error);
    expect(result.split.total).toBe(1n << 32n);
    expect(result.split.subnets).toHaveLength(SPLIT_LIMIT);
    expect(result.split.subnets[1]).toBe('2001:db8:0:1::/64');
  });

  it('splits an IPv6 /126 into /128 addresses', () => {
    const result = splitSubnet(info('2001:db8::/126'), 128);
    if (!result.ok) throw new Error(result.error);
    expect(result.split.subnets).toEqual([
      '2001:db8::/128',
      '2001:db8::1/128',
      '2001:db8::2/128',
      '2001:db8::3/128',
    ]);
  });

  it('rejects a prefix that is not longer or out of range', () => {
    const subnet = info('192.168.1.0/24');
    expect(splitSubnet(subnet, 24)).toEqual({ ok: false, error: 'subnetError.splitLonger' });
    expect(splitSubnet(subnet, 8)).toEqual({ ok: false, error: 'subnetError.splitLonger' });
    expect(splitSubnet(subnet, 33)).toEqual({ ok: false, error: 'subnetError.splitRange' });
    expect(splitSubnet(subnet, 2.5)).toEqual({ ok: false, error: 'subnetError.splitRange' });
    expect(splitSubnet(info('::/0'), 129)).toEqual({ ok: false, error: 'subnetError.splitRange' });
  });
});
