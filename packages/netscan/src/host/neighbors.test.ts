import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatIpv4 } from '../shared/ipv4';
import {
  normalizeMac,
  parseIpNeigh,
  parseMacArp,
  parseProcArp,
  parseWindowsArp,
  readNeighbors,
  type NeighborTable,
} from './neighbors';

const fixture = (name: string): string => readFileSync(join(__dirname, 'fixtures', name), 'utf8');
const entries = (table: NeighborTable): [string, string][] =>
  [...table.entries()].map(([ip, mac]) => [formatIpv4(ip), mac]);

describe('normalizeMac', () => {
  it('pads, lowercases and uses colons', () => {
    expect(normalizeMac('a0:4:6b:c:1d:e2')).toBe('a0:04:6b:0c:1d:e2');
    expect(normalizeMac('3C-22-FB-9A-10-07')).toBe('3c:22:fb:9a:10:07');
  });

  it('drops malformed, zero, broadcast and multicast addresses', () => {
    for (const bad of [
      '',
      'a0:04:6b:0c:1d',
      'a0:04:6b:0c:1d:e2:00',
      'zz:04:6b:0c:1d:e2',
      '123:4:5:6:7:8',
      '00:00:00:00:00:00',
      'ff:ff:ff:ff:ff:ff',
      '01:00:5e:00:00:fb',
    ]) {
      expect(normalizeMac(bad), bad).toBeNull();
    }
  });
});

describe('neighbor table parsers', () => {
  const expected: [string, string][] = [
    ['192.168.1.1', 'a0:04:6b:0c:1d:e2'],
    ['192.168.1.23', '3c:22:fb:9a:10:07'],
  ];

  it('reads macOS arp -an', () => {
    expect(entries(parseMacArp(fixture('mac-arp.txt')))).toEqual(expected);
  });

  it('reads Windows arp -a in English and German', () => {
    expect(entries(parseWindowsArp(fixture('windows-arp-en.txt')))).toEqual(expected);
    expect(entries(parseWindowsArp(fixture('windows-arp-de.txt')))).toEqual([
      ['10.0.0.1', '5c:e9:31:02:aa:01'],
      ['10.0.0.12', '00:11:32:7f:00:0c'],
    ]);
  });

  it('reads Linux /proc/net/arp and ip neigh', () => {
    expect(entries(parseProcArp(fixture('linux-proc-arp.txt')))).toEqual(expected);
    expect(entries(parseIpNeigh(fixture('linux-ip-neigh.txt')))).toEqual(expected);
  });

  it('ignores garbage', () => {
    expect(parseMacArp('? (999.1.1.1) at a0:04:6b:0c:1d:e2 on en0\n\u0000\n').size).toBe(0);
    expect(parseWindowsArp('  1.2.3.4 a0:04:6b:0c:1d:e2 dynamic').size).toBe(0);
    expect(parseProcArp('').size).toBe(0);
  });
});

describe('readNeighbors', () => {
  it('falls back to ip neigh when /proc/net/arp cannot be read', async () => {
    const calls: string[] = [];
    const table = await readNeighbors({
      platform: 'linux',
      readText: async () => {
        throw Object.assign(new Error('denied'), { code: 'EACCES' });
      },
      find: async () => '/usr/sbin/ip',
      run: async (file, args) => {
        calls.push([file, ...args].join(' '));
        return { code: 0, stdout: fixture('linux-ip-neigh.txt') };
      },
    });
    expect(calls).toEqual(['/usr/sbin/ip -4 neigh show']);
    expect(table.size).toBe(2);
  });

  it('runs arp from the Windows system folder', async () => {
    const calls: string[] = [];
    await readNeighbors({
      platform: 'win32',
      env: { SystemRoot: 'C:\\Windows' },
      run: async (file, args) => {
        calls.push([file, ...args].join(' '));
        return { code: 0, stdout: '' };
      },
    });
    expect(calls).toEqual(['C:\\Windows\\System32\\ARP.EXE -a']);
  });
});
