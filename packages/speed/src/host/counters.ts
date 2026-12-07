import type { LiveSample } from '@kentedesk/contracts';
import type { CommandRunner } from './exec';
import type { PowerShellSession } from './powershell';

/** Byte counters of one interface since it came up. */
export interface InterfaceCounters {
  readonly name: string;
  readonly rxBytes: number;
  readonly txBytes: number;
}

/** Reads the byte counters of the physical, active interfaces. One per OS. */
export interface CounterReader {
  read(): Promise<InterfaceCounters[]>;
}

/**
 * Interfaces that do not carry traffic of their own, or carry traffic that is
 * already counted on a physical interface (VPN tunnels, bridges, containers).
 * Counting them would double the rate.
 */
const VIRTUAL_PREFIXES = [
  'lo',
  'utun',
  'awdl',
  'llw',
  'bridge',
  'docker',
  'veth',
  'vmnet',
  'vboxnet',
  'virbr',
  'br-',
  'gif',
  'stf',
  'anpi',
  'ap',
  'tun',
  'tap',
  'wg',
  'ppp',
  'ipsec',
  'tailscale',
  'zt',
  'lxc',
  'lxd',
  'cni',
  'flannel',
  'podman',
  'vEthernet',
];

export function isVirtualInterface(name: string): boolean {
  const lower = name.toLowerCase();
  return VIRTUAL_PREFIXES.some((prefix) => lower.startsWith(prefix.toLowerCase()));
}

const toNumber = (text: string | undefined): number | null => {
  if (text === undefined || !/^\d+$/.test(text)) return null;
  return Number(text);
};

/** Parses Linux /proc/net/dev. Receive bytes is the first column, transmit bytes the ninth. */
export function parseProcNetDev(text: string): InterfaceCounters[] {
  const result: InterfaceCounters[] = [];
  for (const line of text.split('\n')) {
    const colon = line.indexOf(':');
    if (colon < 0) continue;
    const name = line.slice(0, colon).trim();
    if (!name || name.includes('|')) continue;
    const fields = line
      .slice(colon + 1)
      .trim()
      .split(/\s+/);
    const rxBytes = toNumber(fields[0]);
    const txBytes = toNumber(fields[8]);
    if (rxBytes === null || txBytes === null) continue;
    result.push({ name, rxBytes, txBytes });
  }
  return result;
}

/**
 * Parses `netstat -ibn` on macOS. Only the "<Link#n>" row of each interface
 * holds its totals; the address rows repeat them. The Address column is empty
 * for some interfaces, so the byte columns are counted from the end of the
 * row: Ibytes is fifth from last and Obytes second from last. A name ending
 * in "*" is an interface that is down.
 */
export function parseNetstatIbn(text: string): InterfaceCounters[] {
  const result: InterfaceCounters[] = [];
  const seen = new Set<string>();
  for (const line of text.split('\n')) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 10 || !fields[2]?.startsWith('<Link#')) continue;
    const name = fields[0] ?? '';
    if (name.endsWith('*') || seen.has(name)) continue;
    const rxBytes = toNumber(fields[fields.length - 5]);
    const txBytes = toNumber(fields[fields.length - 2]);
    if (rxBytes === null || txBytes === null) continue;
    seen.add(name);
    result.push({ name, rxBytes, txBytes });
  }
  return result;
}

/**
 * Parses the JSON the Windows counter script prints: an array of
 * { Name, ReceivedBytes, SentBytes }. PowerShell prints a single object
 * without the array, so both forms are accepted.
 */
export function parseWindowsAdapterStats(text: string): InterfaceCounters[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  const value: unknown = JSON.parse(trimmed);
  const items = Array.isArray(value) ? value : [value];
  const result: InterfaceCounters[] = [];
  for (const item of items) {
    if (typeof item !== 'object' || item === null) continue;
    const { Name, ReceivedBytes, SentBytes } = item as Record<string, unknown>;
    if (typeof Name !== 'string' || typeof ReceivedBytes !== 'number') continue;
    if (typeof SentBytes !== 'number') continue;
    result.push({ name: Name, rxBytes: ReceivedBytes, txBytes: SentBytes });
  }
  return result;
}

const physical = (counters: InterfaceCounters[]): InterfaceCounters[] =>
  counters.filter((entry) => !isVirtualInterface(entry.name));

export function linuxCounterReader(readText: (path: string) => Promise<string>): CounterReader {
  return {
    read: async () => physical(parseProcNetDev(await readText('/proc/net/dev'))),
  };
}

export function macCounterReader(run: CommandRunner): CounterReader {
  return {
    read: async () => physical(parseNetstatIbn(await run('netstat', ['-ibn']))),
  };
}

/**
 * Physical adapters that are up. Get-NetAdapter -Physical already leaves out
 * Hyper-V switches, VPN adapters and loopback.
 */
export const WINDOWS_COUNTER_SCRIPT =
  "ConvertTo-Json -Compress -InputObject @(Get-NetAdapter -Physical | Where-Object Status -eq 'Up' | ForEach-Object { Get-NetAdapterStatistics -Name $_.Name } | Select-Object Name,ReceivedBytes,SentBytes)";

export function windowsCounterReader(shell: PowerShellSession): CounterReader {
  return {
    read: async () => physical(parseWindowsAdapterStats(await shell.run(WINDOWS_COUNTER_SCRIPT))),
  };
}

/**
 * Turns successive counter readings into bits per second. Works per
 * interface: an interface whose counters went down (reset, wrap or a new
 * interface with the same name) adds 0 for that interval, and an interface
 * that just appeared adds 0 until its second reading.
 */
export class RateMeter {
  private last: { at: number; counters: Map<string, InterfaceCounters> } | null = null;

  /** Returns null for the first reading, which only sets the baseline. */
  update(counters: readonly InterfaceCounters[], at: number): LiveSample | null {
    const current = new Map(counters.map((entry) => [entry.name, entry]));
    const last = this.last;
    this.last = { at, counters: current };
    if (!last || at <= last.at) return null;
    let rx = 0;
    let tx = 0;
    for (const entry of current.values()) {
      const before = last.counters.get(entry.name);
      if (!before) continue;
      rx += Math.max(0, entry.rxBytes - before.rxBytes);
      tx += Math.max(0, entry.txBytes - before.txBytes);
    }
    const seconds = (at - last.at) / 1000;
    return {
      t: Math.round(at),
      rxBps: (rx * 8) / seconds,
      txBps: (tx * 8) / seconds,
    };
  }

  reset(): void {
    this.last = null;
  }
}
