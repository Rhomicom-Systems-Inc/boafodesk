import { win32 } from 'node:path';
import { TRACEROUTE_MAX_HOPS, type TracerouteHop } from '@boafodesk/contracts';
import { windowsSystem32 } from '../../shared/command';
import { canonicalAddress } from '../../shared/ipv6';
import type { StreamRunner } from '../../shared/stream-command';
import type { ResolvedTarget } from './resolve';

/** A whole trace is stopped after this long. 30 hops of 3 probes waiting 2 s each is 180 s. */
export const TRACE_LIMIT_MS = 200_000;
/** Probes per hop and the wait for each, in seconds. */
const PROBES = 3;
const WAIT_SECONDS = 2;
/** Most addresses and times kept for one hop. */
const MAX_PER_HOP = 9;

/** Where each OS keeps its traceroute. Absolute paths, so PATH cannot swap the program. */
export function tracerouteCandidates(
  platform: NodeJS.Platform,
  family: 4 | 6,
  env: NodeJS.ProcessEnv,
): string[] {
  if (platform === 'win32') return [win32.join(windowsSystem32(env), 'TRACERT.EXE')];
  if (platform === 'darwin') {
    return [family === 6 ? '/usr/sbin/traceroute6' : '/usr/sbin/traceroute'];
  }
  return ['/usr/bin/traceroute', '/usr/sbin/traceroute', '/bin/traceroute', '/sbin/traceroute'];
}

/** Arguments for a numeric trace of at most TRACEROUTE_MAX_HOPS hops. */
export function tracerouteArgs(platform: NodeJS.Platform, target: ResolvedTarget): string[] {
  const hops = String(TRACEROUTE_MAX_HOPS);
  if (platform === 'win32') {
    return [
      '-d',
      '-h',
      hops,
      '-w',
      String(WAIT_SECONDS * 1000),
      `-${target.family}`,
      target.address,
    ];
  }
  const common = ['-n', '-q', String(PROBES), '-w', String(WAIT_SECONDS), '-m', hops];
  // macOS has traceroute6 for IPv6 and takes no family flag.
  if (platform === 'darwin') return [...common, target.address];
  return [...common, `-${target.family}`, target.address];
}

const TIME = /^<?(\d+(?:\.\d+)?)(ms)?$/i;

/**
 * Reads traceroute output line by line. Only a line that starts with a hop
 * number opens a hop, and an indented line that starts with an address adds
 * to the hop before it (a second router answering the same hop). From those
 * lines only addresses, "*" and numbers are read; every other word, such as
 * Windows' localized "Request timed out." or "!H" marks, is ignored.
 */
export class TracerouteParser {
  private current: { hop: number; addresses: string[]; rttMs: (number | null)[] } | null = null;

  /** The hop a line opened or added to, or null when the line is not part of a hop. */
  line(text: string): TracerouteHop | null {
    const opened = /^\s*(\d{1,3})\s+(.*)$/.exec(text);
    let rest: string;
    if (opened) {
      const hop = Number(opened[1]);
      if (hop < 1 || hop > TRACEROUTE_MAX_HOPS) return null;
      this.current = { hop, addresses: [], rttMs: [] };
      rest = opened[2] ?? '';
    } else if (this.current && /^\s+\S/.test(text) && this.startsWithAddress(text)) {
      rest = text;
    } else {
      return null;
    }
    const hop = this.current;
    if (!hop) return null;
    for (const word of rest.trim().split(/\s+/)) {
      const token = word.replace(/^[[(]+|[\]),:]+$/g, '');
      const address = canonicalAddress(token);
      if (address) {
        if (!hop.addresses.includes(address.address) && hop.addresses.length < MAX_PER_HOP) {
          hop.addresses.push(address.address);
        }
        continue;
      }
      if (token === '*') {
        if (hop.rttMs.length < MAX_PER_HOP) hop.rttMs.push(null);
        continue;
      }
      const time = TIME.exec(token);
      if (time && hop.rttMs.length < MAX_PER_HOP) hop.rttMs.push(Number(time[1]));
    }
    return { hop: hop.hop, addresses: [...hop.addresses], rttMs: [...hop.rttMs] };
  }

  private startsWithAddress(text: string): boolean {
    const first = text.trim().split(/\s+/)[0] ?? '';
    return canonicalAddress(first.replace(/^[[(]+|[\]),:]+$/g, '')) !== null;
  }
}

export interface TraceDeps {
  readonly stream: StreamRunner;
  readonly platform: NodeJS.Platform;
  /** Path of the OS traceroute for the family, or null when there is none. */
  readonly traceroute: string | null;
  readonly limitMs?: number;
}

/** Runs the OS traceroute and reports each hop as it grows. Resolves false when the time limit ended it. */
export async function runTraceroute(
  target: ResolvedTarget,
  signal: AbortSignal,
  deps: TraceDeps,
  report: (hop: TracerouteHop) => void,
): Promise<boolean> {
  if (deps.traceroute === null) throw new Error('traceroute is not available');
  const parser = new TracerouteParser();
  const { code } = await deps.stream(deps.traceroute, tracerouteArgs(deps.platform, target), {
    timeoutMs: deps.limitMs ?? TRACE_LIMIT_MS,
    signal,
    onLine: (line) => {
      const hop = parser.line(line);
      if (hop) report(hop);
    },
  });
  return code !== null;
}
