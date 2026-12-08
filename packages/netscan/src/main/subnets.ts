import type { NetworkInterfaceInfo } from 'node:os';
import type { LocalSubnet } from '@boafodesk/contracts';
import {
  broadcastOf,
  formatIpv4,
  maskPrefix,
  parseIpv4,
  subnetOf,
  type Subnet,
} from '../shared/ipv4';

/** What os.networkInterfaces() returns. Injected so tests can fake it. */
export type InterfaceTable = NodeJS.Dict<NetworkInterfaceInfo[]>;

/** The interface and gateway of the default route, as far as they are known. */
export interface DefaultRoute {
  readonly interfaceName: string | null;
  readonly gateway: number | null;
}

/** Subnets wider than this are narrowed for the target picker. */
const PICKER_MIN_PREFIX = 16;

export interface InterfaceAddress {
  readonly interfaceName: string;
  readonly address: number;
  readonly subnet: Subnet;
  readonly internal: boolean;
}

/** Every IPv4 address of the machine with its subnet, in OS order. */
export function interfaceAddresses(table: InterfaceTable): InterfaceAddress[] {
  const result: InterfaceAddress[] = [];
  for (const [interfaceName, entries] of Object.entries(table)) {
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4') continue;
      const address = parseIpv4(entry.address);
      const prefix = maskPrefix(entry.netmask);
      if (address === null || prefix === null) continue;
      result.push({
        interfaceName,
        address,
        subnet: subnetOf(address, prefix),
        internal: entry.internal,
      });
    }
  }
  return result;
}

/** Subnets of every address, loopback included, at their full size. Used for scope. */
export const scopeSubnets = (table: InterfaceTable): Subnet[] =>
  interfaceAddresses(table).map((entry) => entry.subnet);

/** Subnets of non-loopback interfaces at their full size. Used for MAC lookups and names. */
export const linkSubnets = (table: InterfaceTable): Subnet[] =>
  interfaceAddresses(table)
    .filter((entry) => !entry.internal)
    .map((entry) => entry.subnet);

/** Broadcast addresses of the non-loopback subnets that have one (prefix 30 or shorter). */
export function broadcastAddresses(table: InterfaceTable): number[] {
  const seen = new Set<number>();
  for (const entry of interfaceAddresses(table)) {
    if (entry.internal || entry.subnet.prefix > 30) continue;
    seen.add(broadcastOf(entry.subnet));
  }
  return [...seen];
}

/**
 * Subnets for the target picker: non-loopback interfaces, the default route's
 * first. Subnets wider than a /16 become the /16 around the address.
 */
export function localSubnets(table: InterfaceTable, route: DefaultRoute): LocalSubnet[] {
  const entries = interfaceAddresses(table).filter((entry) => !entry.internal);
  const primaryIndex = Math.max(
    0,
    entries.findIndex((entry) => entry.interfaceName === route.interfaceName),
  );
  const subnets = entries.map((entry, index): LocalSubnet => {
    const subnet =
      entry.subnet.prefix < PICKER_MIN_PREFIX
        ? subnetOf(entry.address, PICKER_MIN_PREFIX)
        : entry.subnet;
    return {
      interface: entry.interfaceName.slice(0, 128),
      address: formatIpv4(entry.address),
      cidr: `${formatIpv4(subnet.network)}/${subnet.prefix}`,
      primary: index === primaryIndex,
    };
  });
  return subnets.sort((a, b) => Number(b.primary) - Number(a.primary));
}

/** Parses /proc/net/route: the default route has destination and mask 00000000. */
export function parseLinuxRoutes(text: string): DefaultRoute {
  for (const line of text.split('\n').slice(1)) {
    const fields = line.trim().split(/\s+/);
    const [name, destination, gatewayHex, , , , , mask] = fields;
    if (!name || destination !== '00000000' || mask !== '00000000' || !gatewayHex) continue;
    if (!/^[0-9A-Fa-f]{8}$/.test(gatewayHex)) continue;
    // The kernel prints the address in host (little-endian) byte order.
    const raw = Number.parseInt(gatewayHex, 16);
    const gateway = parseIpv4(
      [raw & 0xff, (raw >>> 8) & 0xff, (raw >>> 16) & 0xff, raw >>> 24].join('.'),
    );
    return { interfaceName: name, gateway: gateway === 0 ? null : gateway };
  }
  return { interfaceName: null, gateway: null };
}

/** Parses `route -n get default` on macOS. */
export function parseMacRoute(text: string): DefaultRoute {
  const gatewayText = /^\s*gateway:\s*(\S+)\s*$/m.exec(text)?.[1];
  const interfaceName = /^\s*interface:\s*(\S+)\s*$/m.exec(text)?.[1] ?? null;
  return {
    interfaceName,
    gateway: gatewayText === undefined ? null : parseIpv4(gatewayText),
  };
}

/**
 * Parses `route print -4 0.0.0.0` on Windows. Headers are localized, so the
 * default route is found by its shape: 0.0.0.0, 0.0.0.0, gateway, interface
 * address, metric. The interface is named through the interface table.
 */
export function parseWindowsRoute(text: string, table: InterfaceTable): DefaultRoute {
  let best: { gateway: number; address: number; metric: number } | null = null;
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*0\.0\.0\.0\s+0\.0\.0\.0\s+(\S+)\s+(\S+)\s+(\d+)\s*$/.exec(line);
    if (!match) continue;
    const gateway = parseIpv4(match[1] ?? '');
    const address = parseIpv4(match[2] ?? '');
    const metric = Number(match[3]);
    if (gateway === null || address === null) continue;
    if (!best || metric < best.metric) best = { gateway, address, metric };
  }
  if (!best) return { interfaceName: null, gateway: null };
  const address = best.address;
  const owner = interfaceAddresses(table).find((entry) => entry.address === address);
  return { interfaceName: owner?.interfaceName ?? null, gateway: best.gateway };
}
