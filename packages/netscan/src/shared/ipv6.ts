/**
 * IPv6 helpers shared by scan-host, main and the renderer. Addresses are
 * handled as unsigned 128-bit bigints; text goes through parseIpv6 and comes
 * back through formatIpv6 (RFC 5952 form), so every address passed on is canonical.
 */

import { formatIpv4, parseIpv4 } from './ipv4';

const GROUP = /^[0-9a-fA-F]{1,4}$/;
export const IPV6_MAX = (1n << 128n) - 1n;

/** Parses each group list ("1:2:3" or a trailing dotted IPv4) into 16-bit numbers, or null. */
function groupsOf(text: string, allowIpv4: boolean): number[] | null {
  if (text === '') return [];
  const parts = text.split(':');
  const groups: number[] = [];
  for (const [index, part] of parts.entries()) {
    if (allowIpv4 && index === parts.length - 1 && part.includes('.')) {
      const v4 = parseIpv4(part);
      if (v4 === null) return null;
      groups.push(v4 >>> 16, v4 & 0xffff);
      continue;
    }
    if (!GROUP.test(part)) return null;
    groups.push(parseInt(part, 16));
  }
  return groups;
}

/** The address as a bigint, or null. Accepts "::" once and a dotted IPv4 tail. No zones, no brackets. */
export function parseIpv6(text: string): bigint | null {
  if (text.length > 45 || !text.includes(':')) return null;
  const halves = text.split('::');
  if (halves.length > 2) return null;
  let groups: number[];
  if (halves.length === 2) {
    const head = groupsOf(halves[0] ?? '', false);
    const tail = groupsOf(halves[1] ?? '', true);
    if (head === null || tail === null || head.length + tail.length > 7) return null;
    groups = [...head, ...new Array<number>(8 - head.length - tail.length).fill(0), ...tail];
  } else {
    const all = groupsOf(text, true);
    if (all === null || all.length !== 8) return null;
    groups = all;
  }
  return groups.reduce((value, group) => (value << 16n) | BigInt(group), 0n);
}

/** RFC 5952: lowercase, leading zeros dropped, the longest run of two or more zero groups as "::". */
export function formatIpv6(value: bigint): string {
  const groups: number[] = [];
  for (let shift = 112n; shift >= 0n; shift -= 16n) groups.push(Number((value >> shift) & 0xffffn));
  let bestStart = -1;
  let bestLength = 1;
  for (let start = 0; start < 8; start += 1) {
    let length = 0;
    while (start + length < 8 && groups[start + length] === 0) length += 1;
    if (length > bestLength) {
      bestStart = start;
      bestLength = length;
    }
  }
  const hex = groups.map((group) => group.toString(16));
  if (bestStart === -1) return hex.join(':');
  const head = hex.slice(0, bestStart).join(':');
  const tail = hex.slice(bestStart + bestLength).join(':');
  return `${head}::${tail}`;
}

/** The netmask of a prefix length. */
export function ipv6PrefixMask(prefix: number): bigint {
  return prefix === 0 ? 0n : (IPV6_MAX << BigInt(128 - prefix)) & IPV6_MAX;
}

/** Canonical text of an IPv4 or IPv6 address, or null when it is neither. */
export function canonicalAddress(text: string): { address: string; family: 4 | 6 } | null {
  const v4 = parseIpv4(text);
  if (v4 !== null) return { address: formatIpv4(v4), family: 4 };
  const v6 = parseIpv6(text);
  if (v6 !== null) return { address: formatIpv6(v6), family: 6 };
  return null;
}

/**
 * The address in one word of command output, or null. Brackets, parentheses,
 * trailing commas and a zone are dropped. A trailing colon ("Reply from ::1:")
 * is dropped only when the word does not parse with it, so "2001:db8::" keeps its "::".
 */
export function addressInWord(word: string): { address: string; family: 4 | 6 } | null {
  const parse = (text: string): { address: string; family: 4 | 6 } | null =>
    canonicalAddress(
      text
        .replace(/^[[(]+/, '')
        .replace(/[\]),]+$/, '')
        .replace(/%[^%]*$/, ''),
    );
  return parse(word) ?? (word.endsWith(':') ? parse(word.slice(0, -1)) : null);
}
