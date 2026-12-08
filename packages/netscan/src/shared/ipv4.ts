/**
 * IPv4 helpers shared by main and the scan-host process. Addresses are
 * handled as unsigned 32-bit numbers; text goes through parseIpv4 and comes
 * back through formatIpv4, so every address passed on is canonical.
 */

const OCTET = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;

/** The address as a number, or null. Rejects leading zeros, which some tools read as octal. */
export function parseIpv4(text: string): number | null {
  const parts = text.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!OCTET.test(part)) return null;
    value = value * 256 + Number(part);
  }
  return value;
}

export function formatIpv4(value: number): string {
  return [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join('.');
}

/** The netmask of a prefix length, as a number. */
export function prefixMask(prefix: number): number {
  return prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
}

/** The prefix length of a netmask such as "255.255.255.0", or null when it is not contiguous. */
export function maskPrefix(mask: string): number | null {
  const value = parseIpv4(mask);
  if (value === null) return null;
  for (let prefix = 0; prefix <= 32; prefix += 1) {
    if (prefixMask(prefix) === value) return prefix;
  }
  return null;
}

export interface Subnet {
  /** Network address. */
  readonly network: number;
  readonly prefix: number;
}

export function subnetOf(address: number, prefix: number): Subnet {
  return { network: (address & prefixMask(prefix)) >>> 0, prefix };
}

export function inSubnet(address: number, subnet: Subnet): boolean {
  return (address & prefixMask(subnet.prefix)) >>> 0 === subnet.network;
}

/** The last address of the subnet. */
export function broadcastOf(subnet: Subnet): number {
  return (subnet.network | ~prefixMask(subnet.prefix)) >>> 0;
}

const block = (text: string, prefix: number): Subnet => subnetOf(parseIpv4(text) ?? 0, prefix);

const LOOPBACK = block('127.0.0.0', 8);

/** RFC 1918, carrier-grade NAT (also used by VPNs) and link-local. */
const PRIVATE_BLOCKS: readonly Subnet[] = [
  block('10.0.0.0', 8),
  block('172.16.0.0', 12),
  block('192.168.0.0', 16),
  block('100.64.0.0', 10),
  block('169.254.0.0', 16),
];

export const isLoopback = (address: number): boolean => inSubnet(address, LOOPBACK);

export const isPrivate = (address: number): boolean =>
  PRIVATE_BLOCKS.some((subnet) => inSubnet(address, subnet));

/** 0/8, multicast (224/4), reserved (240/4) and 255.255.255.255: never scanned. */
export const isForbidden = (address: number): boolean =>
  address < 0x01000000 || address >= 0xe0000000;
