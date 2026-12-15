import { win32 } from 'node:path';
import { canonicalAddress } from '../../shared/ipv6';
import { windowsSystem32, type CommandRunner } from '../../shared/command';
import { pingCandidates, PING_TIMEOUT_MS } from '../ping';
import type { ResolvedTarget } from './resolve';
import { sleep } from './sleep';

/** Echoes start at least this far apart, start to start, and never overlap. */
export const PING_INTERVAL_MS = 1_000;
/** Hard limit on one echo's command. macOS ping6 has no reply timeout, so this ends it. */
const COMMAND_LIMIT_MS = 3_000;

/** Where the OS ping for a family lives. macOS has a separate ping6. */
export function toolPingCandidates(
  platform: NodeJS.Platform,
  family: 4 | 6,
  env: NodeJS.ProcessEnv,
): string[] {
  if (platform === 'darwin' && family === 6) return ['/sbin/ping6'];
  if (platform === 'win32') return [win32.join(windowsSystem32(env), 'PING.EXE')];
  return pingCandidates(platform, env);
}

/** Arguments for one echo. The address is canonical text we formatted. */
export function toolPingArgs(platform: NodeJS.Platform, target: ResolvedTarget): string[] {
  const { address, family } = target;
  if (platform === 'win32') {
    return ['-n', '1', '-w', String(PING_TIMEOUT_MS), `-${family}`, address];
  }
  if (platform === 'darwin') {
    // ping6 takes no reply timeout; the command limit ends a lost echo.
    return family === 6
      ? ['-n', '-c', '1', address]
      : ['-n', '-c', '1', '-W', String(PING_TIMEOUT_MS), address];
  }
  // iputils and BusyBox take the wait in whole seconds.
  return [
    '-n',
    '-c',
    '1',
    '-W',
    String(Math.max(1, Math.round(PING_TIMEOUT_MS / 1000))),
    `-${family}`,
    address,
  ];
}

const RTT = /[=<]\s*(\d+(?:\.\d+)?)\s*ms/i;

/** True when a word of the line is the target address, compared by value. */
function namesAddress(line: string, address: string): boolean {
  for (const word of line.split(/[\s,]+/)) {
    const token = word.replace(/^[[(]+|[\]):]+$/g, '').replace(/%.*$/, '');
    if (canonicalAddress(token)?.address === address) return true;
  }
  return false;
}

/**
 * The round trip of a reply, read from numbers only, or null when the output
 * holds no reply. macOS and Linux run with LC_ALL=C and mark a reply line
 * with "ttl=" (or "hlim=" from macOS ping6). Windows prints "TTL=" on IPv4
 * replies in every language, but IPv6 replies carry no TTL, so there the
 * reply line is the one that names the target and has a time.
 */
export function parseReply(
  platform: NodeJS.Platform,
  target: ResolvedTarget,
  code: number | null,
  stdout: string,
): number | null | 'none' {
  if (code !== 0) return 'none';
  for (const line of stdout.split(/\r?\n/)) {
    const isReply =
      platform !== 'win32'
        ? /\b(ttl|hlim)=/i.test(line)
        : target.family === 4
          ? /TTL=/i.test(line)
          : namesAddress(line, target.address) && RTT.test(line);
    if (!isReply) continue;
    const match = RTT.exec(line);
    return match ? Number(match[1]) : null;
  }
  // Exit code 0 without a reply line: Windows "destination unreachable" from a router.
  return platform === 'win32' ? 'none' : null;
}

export interface PingDeps {
  readonly run: CommandRunner;
  readonly platform: NodeJS.Platform;
  /** Path of the OS ping for the family, or null when there is none. */
  readonly ping: string | null;
  readonly now?: () => number;
  readonly wait?: (ms: number, signal: AbortSignal) => Promise<void>;
}

/**
 * Pings one address `count` times, or until the signal aborts when count is
 * null. Reports each echo with its sequence number and round trip (null when lost).
 */
export async function runPing(
  target: ResolvedTarget,
  count: number | null,
  signal: AbortSignal,
  deps: PingDeps,
  report: (seq: number, rttMs: number | null) => void,
): Promise<void> {
  if (deps.ping === null) throw new Error('ping is not available');
  const now = deps.now ?? (() => performance.now());
  const wait = deps.wait ?? sleep;
  const args = toolPingArgs(deps.platform, target);
  for (let seq = 1; count === null || seq <= count; seq += 1) {
    const started = now();
    const output = await deps.run(deps.ping, args, { timeoutMs: COMMAND_LIMIT_MS, signal });
    const reply = parseReply(deps.platform, target, output.code, output.stdout);
    const rtt = reply === 'none' ? null : (reply ?? now() - started);
    report(seq, rtt === null ? null : Math.round(rtt * 100) / 100);
    if (count !== null && seq >= count) break;
    const rest = PING_INTERVAL_MS - (now() - started);
    if (rest > 0) await wait(rest, signal);
    signal.throwIfAborted();
  }
}
