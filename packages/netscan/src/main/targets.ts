import { SCAN_MAX_ADDRESSES, type TargetCheck, type TargetScope } from '@boafodesk/contracts';
import {
  broadcastOf,
  inSubnet,
  isForbidden,
  isLoopback,
  isPrivate,
  parseIpv4,
  subnetOf,
  type Subnet,
} from '../shared/ipv4';

/** An inclusive run of addresses. */
export interface AddressRange {
  readonly start: number;
  readonly end: number;
}

export type ParsedTarget =
  | { readonly ok: true; readonly ranges: readonly AddressRange[]; readonly count: number }
  | { readonly ok: false; readonly error: string };

/** Smallest prefix a CIDR may have before it is refused without counting. */
const MIN_PREFIX = 32 - Math.log2(SCAN_MAX_ADDRESSES);
/** CIDRs of this prefix or shorter lose their network and broadcast addresses. */
const SKIP_EDGES_MAX_PREFIX = 24;
const MAX_TOKEN_SHOWN = 64;

const shown = (token: string): string =>
  token.length > MAX_TOKEN_SHOWN ? `${token.slice(0, MAX_TOKEN_SHOWN)}...` : token;

type TokenResult = { range: AddressRange } | { error: string };

function parseToken(token: string): TokenResult {
  const invalid = { error: `"${shown(token)}" is not an IPv4 address, range or CIDR.` };
  const slash = token.indexOf('/');
  if (slash >= 0) {
    const address = parseIpv4(token.slice(0, slash));
    const prefixText = token.slice(slash + 1);
    if (address === null || !/^(3[0-2]|[12]?\d)$/.test(prefixText)) return invalid;
    const prefix = Number(prefixText);
    if (prefix < MIN_PREFIX) {
      return { error: `"${shown(token)}" is larger than a /${MIN_PREFIX}.` };
    }
    const subnet = subnetOf(address, prefix);
    const last = broadcastOf(subnet);
    if (prefix <= SKIP_EDGES_MAX_PREFIX) {
      return { range: { start: subnet.network + 1, end: last - 1 } };
    }
    return { range: { start: subnet.network, end: last } };
  }
  const dash = token.indexOf('-');
  if (dash >= 0) {
    const start = parseIpv4(token.slice(0, dash));
    const endText = token.slice(dash + 1);
    if (start === null) return invalid;
    let end: number | null;
    if (/^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/.test(endText)) {
      end = ((start & 0xffffff00) >>> 0) + Number(endText);
    } else {
      end = parseIpv4(endText);
    }
    if (end === null) return invalid;
    if (end < start) return { error: `"${shown(token)}" ends before it starts.` };
    return { range: { start, end } };
  }
  const address = parseIpv4(token);
  return address === null ? invalid : { range: { start: address, end: address } };
}

/** Sorts ranges and joins those that overlap or touch. */
function mergeRanges(ranges: AddressRange[]): AddressRange[] {
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  const merged: AddressRange[] = [];
  for (const range of sorted) {
    const last = merged.at(-1);
    if (last && range.start <= last.end + 1) {
      merged[merged.length - 1] = { start: last.start, end: Math.max(last.end, range.end) };
    } else {
      merged.push(range);
    }
  }
  return merged;
}

/**
 * Parses a target as the user typed it: CIDRs, "a-b" ranges, "a-N" short
 * ranges and single addresses, separated by commas or spaces. Duplicates and
 * overlaps count once. Never expands the addresses, so huge input is cheap.
 */
export function parseTarget(text: string): ParsedTarget {
  const tokens = text.split(/[\s,]+/).filter((token) => token !== '');
  if (tokens.length === 0) return { ok: false, error: 'Enter an address, range or CIDR.' };
  const ranges: AddressRange[] = [];
  for (const token of tokens) {
    const result = parseToken(token);
    if ('error' in result) return { ok: false, error: result.error };
    const { start, end } = result.range;
    if (isForbidden(start) || isForbidden(end)) {
      return {
        ok: false,
        error: `"${shown(token)}" includes multicast, reserved or "this network" addresses.`,
      };
    }
    ranges.push(result.range);
  }
  const merged = mergeRanges(ranges);
  const count = merged.reduce((sum, range) => sum + range.end - range.start + 1, 0);
  if (count > SCAN_MAX_ADDRESSES) {
    return {
      ok: false,
      error: `The target has ${count} addresses. A scan covers at most ${SCAN_MAX_ADDRESSES}.`,
    };
  }
  return { ok: true, ranges: merged, count };
}

/** Every address of the ranges, in order. Only call it on a parsed target. */
export function expandRanges(ranges: readonly AddressRange[]): number[] {
  const addresses: number[] = [];
  for (const range of ranges) {
    for (let address = range.start; address <= range.end; address += 1) addresses.push(address);
  }
  return addresses;
}

/**
 * Local when every address is loopback or on a subnet of this machine;
 * public when any address is neither local nor private; private otherwise.
 */
export function classifyScope(
  ranges: readonly AddressRange[],
  localSubnets: readonly Subnet[],
): TargetScope {
  let scope: TargetScope = 'local';
  for (const range of ranges) {
    for (let address = range.start; address <= range.end; address += 1) {
      if (isLoopback(address) || localSubnets.some((subnet) => inSubnet(address, subnet))) {
        continue;
      }
      if (!isPrivate(address)) return 'public';
      scope = 'private';
    }
  }
  return scope;
}

export function checkTarget(text: string, localSubnets: readonly Subnet[]): TargetCheck {
  const parsed = parseTarget(text);
  if (!parsed.ok) return { error: parsed.error, addressCount: 0, scope: 'local' };
  return {
    error: null,
    addressCount: parsed.count,
    scope: classifyScope(parsed.ranges, localSubnets),
  };
}
