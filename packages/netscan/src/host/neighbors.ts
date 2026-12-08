import { readFile } from 'node:fs/promises';
import { win32 } from 'node:path';
import { parseIpv4 } from '../shared/ipv4';
import { firstExecutable, windowsSystem32, type CommandRunner } from '../shared/command';

/** IPv4 address (as a number) to MAC (lowercase, colon-separated). */
export type NeighborTable = Map<number, string>;

/**
 * A MAC as "aa:bb:cc:dd:ee:ff", from colon or dash form with one or two
 * digits per byte (macOS drops leading zeros). Null for malformed input, the
 * all-zero and broadcast addresses and group (multicast) addresses.
 */
export function normalizeMac(text: string): string | null {
  const parts = text.split(/[:-]/);
  if (parts.length !== 6 || parts.some((part) => !/^[0-9a-fA-F]{1,2}$/.test(part))) return null;
  const bytes = parts.map((part) => Number.parseInt(part, 16));
  if (bytes.every((byte) => byte === 0)) return null;
  if (((bytes[0] ?? 0) & 1) === 1) return null;
  return bytes.map((byte) => byte.toString(16).padStart(2, '0')).join(':');
}

function add(table: NeighborTable, ipText: string | undefined, macText: string | undefined): void {
  if (ipText === undefined || macText === undefined) return;
  const ip = parseIpv4(ipText);
  const mac = normalizeMac(macText);
  if (ip !== null && mac !== null) table.set(ip, mac);
}

/** macOS `arp -an`: "? (192.168.1.1) at a0:b1:c2:d3:e4:f5 on en0 ifscope [ethernet]". */
export function parseMacArp(text: string): NeighborTable {
  const table: NeighborTable = new Map();
  for (const line of text.split('\n')) {
    const match =
      /\((\d{1,3}(?:\.\d{1,3}){3})\) at ([0-9a-fA-F]{1,2}(?::[0-9a-fA-F]{1,2}){5}) /.exec(line);
    add(table, match?.[1], match?.[2]);
  }
  return table;
}

/**
 * Windows `arp -a`. Headers and the type column are localized, so each line
 * is matched by shape: an address, then a dash-separated MAC.
 */
export function parseWindowsArp(text: string): NeighborTable {
  const table: NeighborTable = new Map();
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(\d{1,3}(?:\.\d{1,3}){3})\s+([0-9a-fA-F]{2}(?:-[0-9a-fA-F]{2}){5})\s/.exec(
      `${line} `,
    );
    add(table, match?.[1], match?.[2]);
  }
  return table;
}

/** Linux /proc/net/arp. Flags 0x0 marks an incomplete entry. */
export function parseProcArp(text: string): NeighborTable {
  const table: NeighborTable = new Map();
  for (const line of text.split('\n').slice(1)) {
    const [ip, , flags, mac] = line.trim().split(/\s+/);
    if (flags === undefined || Number.parseInt(flags, 16) === 0) continue;
    add(table, ip, mac);
  }
  return table;
}

/** Linux `ip neigh show`: "192.168.1.1 dev eth0 lladdr a0:b1:c2:d3:e4:f5 REACHABLE". */
export function parseIpNeigh(text: string): NeighborTable {
  const table: NeighborTable = new Map();
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    const match = /^(\d{1,3}(?:\.\d{1,3}){3})\s.*\blladdr\s+(\S+)/.exec(trimmed);
    const state = trimmed.split(/\s+/).at(-1) ?? '';
    if (!match || /^(FAILED|INCOMPLETE)$/.test(state)) continue;
    add(table, match[1], match[2]);
  }
  return table;
}

const TIMEOUT_MS = 5_000;

export interface NeighborDeps {
  readonly run: CommandRunner;
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly readText?: (path: string) => Promise<string>;
  readonly find?: (paths: readonly string[]) => Promise<string | null>;
}

/**
 * Reads the OS neighbor (ARP) table once. Empty when the table cannot be
 * read: MACs are then left unknown, which the scan can live with.
 */
export async function readNeighbors(deps: NeighborDeps): Promise<NeighborTable> {
  const platform = deps.platform ?? process.platform;
  const env = deps.env ?? process.env;
  const readText = deps.readText ?? ((path: string) => readFile(path, 'utf8'));
  const find = deps.find ?? firstExecutable;
  if (platform === 'darwin') {
    const output = await deps.run('/usr/sbin/arp', ['-an'], { timeoutMs: TIMEOUT_MS });
    return output.code === 0 ? parseMacArp(output.stdout) : new Map();
  }
  if (platform === 'win32') {
    const output = await deps.run(win32.join(windowsSystem32(env), 'ARP.EXE'), ['-a'], {
      timeoutMs: TIMEOUT_MS,
    });
    return output.code === 0 ? parseWindowsArp(output.stdout) : new Map();
  }
  try {
    return parseProcArp(await readText('/proc/net/arp'));
  } catch (error) {
    const ip = await find(['/usr/sbin/ip', '/sbin/ip', '/usr/bin/ip', '/bin/ip']);
    if (ip === null) throw error;
    const output = await deps.run(ip, ['-4', 'neigh', 'show'], { timeoutMs: TIMEOUT_MS });
    return output.code === 0 ? parseIpNeigh(output.stdout) : new Map();
  }
}
