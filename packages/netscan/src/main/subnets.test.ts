import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { NetworkInterfaceInfo } from 'node:os';
import { describe, expect, it } from 'vitest';
import { formatIpv4 } from '../shared/ipv4';
import { readDefaultRoute } from './route';
import {
  broadcastAddresses,
  linkSubnets,
  localSubnets,
  parseLinuxRoutes,
  parseMacRoute,
  parseWindowsRoute,
  scopeSubnets,
  type InterfaceTable,
} from './subnets';

const fixture = (name: string): string => readFileSync(join(__dirname, 'fixtures', name), 'utf8');

const v4 = (address: string, netmask: string, internal = false): NetworkInterfaceInfo => ({
  address,
  netmask,
  family: 'IPv4',
  mac: '00:00:00:00:00:00',
  internal,
  cidr: null,
});

const table: InterfaceTable = {
  lo0: [v4('127.0.0.1', '255.0.0.0', true)],
  utun3: [v4('10.8.0.6', '255.0.0.0')],
  en0: [
    v4('192.168.1.50', '255.255.255.0'),
    {
      address: 'fe80::1',
      netmask: 'ffff:ffff:ffff:ffff::',
      family: 'IPv6',
      mac: '',
      internal: false,
      cidr: null,
      scopeid: 4,
    },
  ],
  bad: [v4('10.0.0.1', '255.0.255.0')],
};

describe('local subnets', () => {
  it('lists non-loopback IPv4 subnets, primary first, narrowing wide ones to a /16', () => {
    expect(localSubnets(table, { interfaceName: 'en0', gateway: null })).toEqual([
      { interface: 'en0', address: '192.168.1.50', cidr: '192.168.1.0/24', primary: true },
      { interface: 'utun3', address: '10.8.0.6', cidr: '10.8.0.0/16', primary: false },
    ]);
  });

  it('falls back to the first interface when the default route is unknown', () => {
    expect(localSubnets(table, { interfaceName: null, gateway: null })[0]).toMatchObject({
      interface: 'utun3',
      primary: true,
    });
    expect(localSubnets({}, { interfaceName: null, gateway: null })).toEqual([]);
  });

  it('keeps full sizes for scope and lists broadcasts', () => {
    expect(scopeSubnets(table).map((subnet) => subnet.prefix)).toEqual([8, 8, 24]);
    expect(linkSubnets(table)).toHaveLength(2);
    expect(broadcastAddresses(table).map(formatIpv4).sort()).toEqual([
      '10.255.255.255',
      '192.168.1.255',
    ]);
  });
});

describe('default route', () => {
  it('reads /proc/net/route', () => {
    const route = parseLinuxRoutes(fixture('linux-proc-route.txt'));
    expect(route.interfaceName).toBe('eth0');
    expect(route.gateway && formatIpv4(route.gateway)).toBe('192.168.1.1');
    expect(parseLinuxRoutes('Iface\tDestination\n')).toEqual({
      interfaceName: null,
      gateway: null,
    });
  });

  it('reads route -n get default on macOS', () => {
    const route = parseMacRoute(fixture('mac-route-default.txt'));
    expect(route.interfaceName).toBe('en0');
    expect(route.gateway && formatIpv4(route.gateway)).toBe('192.168.1.1');
  });

  it('reads localized route print output on Windows, lowest metric first', () => {
    const windows: InterfaceTable = { Ethernet: [v4('192.168.1.50', '255.255.255.0')] };
    const route = parseWindowsRoute(fixture('windows-route-de.txt'), windows);
    expect(route.interfaceName).toBe('Ethernet');
    expect(route.gateway && formatIpv4(route.gateway)).toBe('192.168.1.1');
  });

  it('runs the right command per OS and treats failures as unknown', async () => {
    const calls: string[] = [];
    const mac = await readDefaultRoute(table, {
      platform: 'darwin',
      run: async (file, args) => {
        calls.push([file, ...args].join(' '));
        return { code: 0, stdout: fixture('mac-route-default.txt') };
      },
    });
    expect(calls).toEqual(['/sbin/route -n get default']);
    expect(mac.interfaceName).toBe('en0');
    const failed = await readDefaultRoute(table, {
      platform: 'linux',
      readText: async () => {
        throw Object.assign(new Error('no proc'), { code: 'ENOENT' });
      },
    });
    expect(failed).toEqual({ interfaceName: null, gateway: null });
  });
});
