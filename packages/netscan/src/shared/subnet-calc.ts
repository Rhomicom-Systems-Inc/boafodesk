/**
 * The subnet calculator of the network tools tab. Pure functions: text in,
 * numbers and canonical text out. IPv4 and IPv6 share one code path on
 * bigints, so a /0 or a /128 needs no special casing.
 *
 * Errors are message keys (without a namespace) that the tab translates.
 */

import { formatIpv4, parseIpv4, maskPrefix } from './ipv4';
import { formatIpv6, parseIpv6 } from './ipv6';

export interface SubnetInfo {
  readonly family: 4 | 6;
  /** The address as typed, in canonical form. */
  readonly address: string;
  readonly prefix: number;
  /** Netmask. IPv4 only. */
  readonly mask: string | null;
  readonly network: string;
  /** Last address of an IPv4 subnet. IPv6 has no broadcast address. */
  readonly broadcast: string | null;
  readonly firstHost: string;
  readonly lastHost: string;
  /** Usable addresses. */
  readonly hostCount: bigint;
  /** Wildcard mask. IPv4 only. */
  readonly wildcard: string | null;
  /** True when the address had host bits set, so the network differs from the address. */
  readonly normalized: boolean;
}

export type SubnetResult =
  { readonly ok: true; readonly info: SubnetInfo } | { readonly ok: false; readonly error: string };

export interface SubnetSplit {
  /** Subnets the split makes in all. */
  readonly total: bigint;
  /** The first subnets, as CIDR text, at most SPLIT_LIMIT. */
  readonly subnets: readonly string[];
}

export type SplitResult =
  | { readonly ok: true; readonly split: SubnetSplit }
  | { readonly ok: false; readonly error: string };

/** Most subnets a split lists. */
export const SPLIT_LIMIT = 256;

const PREFIX = /^\d{1,3}$/;

interface Parsed {
  readonly family: 4 | 6;
  readonly value: bigint;
  readonly prefix: number;
}

const widthOf = (family: 4 | 6): number => (family === 4 ? 32 : 128);

function parseAddress(text: string): { family: 4 | 6; value: bigint } | null {
  const v4 = parseIpv4(text);
  if (v4 !== null) return { family: 4, value: BigInt(v4) };
  const v6 = parseIpv6(text);
  if (v6 !== null) return { family: 6, value: v6 };
  return null;
}

const formatValue = (family: 4 | 6, value: bigint): string =>
  family === 4 ? formatIpv4(Number(value)) : formatIpv6(value);

/** Reads "addr/prefix", "addr/mask" or "addr mask". */
function parseInput(text: string): Parsed | { error: string } {
  const trimmed = text.trim();
  if (trimmed === '') return { error: 'subnetError.empty' };
  const slash = trimmed.split('/');
  const spaced = trimmed.split(/\s+/);
  let addressText: string;
  let prefixText: string;
  if (slash.length === 2) {
    addressText = (slash[0] ?? '').trim();
    prefixText = (slash[1] ?? '').trim();
  } else if (slash.length === 1 && spaced.length === 2) {
    addressText = spaced[0] ?? '';
    prefixText = spaced[1] ?? '';
  } else if (slash.length === 1 && spaced.length === 1) {
    return { error: 'subnetError.noPrefix' };
  } else {
    return { error: 'subnetError.invalid' };
  }
  const address = parseAddress(addressText);
  if (address === null) return { error: 'subnetError.badAddress' };
  if (PREFIX.test(prefixText)) {
    const prefix = Number(prefixText);
    if (prefix > widthOf(address.family)) return { error: 'subnetError.prefixRange' };
    return { ...address, prefix };
  }
  // Anything else must be a dotted netmask, which only IPv4 has.
  if (address.family === 6 || !prefixText.includes('.')) return { error: 'subnetError.badPrefix' };
  const prefix = maskPrefix(prefixText);
  if (prefix === null) {
    return {
      error: parseIpv4(prefixText) === null ? 'subnetError.badMask' : 'subnetError.maskGaps',
    };
  }
  return { ...address, prefix };
}

/**
 * Works out a subnet from text. Host bits in the address are cleared to find
 * the network, and `normalized` says so.
 *
 * Usable hosts: /31 and /127 use both addresses (RFC 3021, RFC 6164), and /32
 * and /128 are one host. Otherwise IPv4 leaves out the network and broadcast
 * addresses. IPv6 has no broadcast, so a /0 to /126 lists the whole range:
 * the first host is the network address and the last is the last address.
 */
export function calculateSubnet(text: string): SubnetResult {
  const parsed = parseInput(text);
  if ('error' in parsed) return { ok: false, error: parsed.error };
  const { family, value, prefix } = parsed;
  const width = widthOf(family);
  const hostBits = BigInt(width - prefix);
  const hostMask = (1n << hostBits) - 1n;
  const allOnes = (1n << BigInt(width)) - 1n;
  const network = value & (allOnes ^ hostMask);
  const last = network | hostMask;

  let firstHost = network;
  let lastHost = last;
  let hostCount = 1n << hostBits;
  if (family === 4 && prefix < 31) {
    firstHost = network + 1n;
    lastHost = last - 1n;
    hostCount -= 2n;
  }

  return {
    ok: true,
    info: {
      family,
      address: formatValue(family, value),
      prefix,
      mask: family === 4 ? formatIpv4(Number(allOnes ^ hostMask)) : null,
      network: formatValue(family, network),
      broadcast: family === 4 ? formatValue(family, last) : null,
      firstHost: formatValue(family, firstHost),
      lastHost: formatValue(family, lastHost),
      hostCount,
      wildcard: family === 4 ? formatIpv4(Number(hostMask)) : null,
      normalized: network !== value,
    },
  };
}

/** Splits a subnet into subnets of a longer prefix. Lists the first SPLIT_LIMIT. */
export function splitSubnet(info: SubnetInfo, newPrefix: number): SplitResult {
  const width = widthOf(info.family);
  if (!Number.isInteger(newPrefix) || newPrefix < 0 || newPrefix > width) {
    return { ok: false, error: 'subnetError.splitRange' };
  }
  if (newPrefix <= info.prefix) return { ok: false, error: 'subnetError.splitLonger' };
  const network =
    info.family === 4 ? BigInt(parseIpv4(info.network) ?? 0) : (parseIpv6(info.network) ?? 0n);
  const total = 1n << BigInt(newPrefix - info.prefix);
  const step = 1n << BigInt(width - newPrefix);
  const shown = total < BigInt(SPLIT_LIMIT) ? Number(total) : SPLIT_LIMIT;
  const subnets: string[] = [];
  for (let index = 0; index < shown; index += 1) {
    subnets.push(`${formatValue(info.family, network + BigInt(index) * step)}/${newPrefix}`);
  }
  return { ok: true, split: { total, subnets } };
}
