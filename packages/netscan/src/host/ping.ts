import { win32 } from 'node:path';
import { formatIpv4 } from '../shared/ipv4';
import { firstExecutable, windowsSystem32, type CommandRunner } from '../shared/command';

/** How long one echo waits for its reply. */
export const PING_TIMEOUT_MS = 1_000;
/** Hard limit on the whole command, in case the OS tool ignores its own timeout. */
const COMMAND_LIMIT_MS = 3_000;

/** Where each OS keeps ping. Absolute paths, so PATH cannot swap the program. */
export function pingCandidates(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  if (platform === 'win32') return [win32.join(windowsSystem32(env), 'PING.EXE')];
  if (platform === 'darwin') return ['/sbin/ping'];
  return ['/usr/bin/ping', '/bin/ping', '/usr/sbin/ping', '/sbin/ping'];
}

/** Arguments for one echo with a short timeout. The address is rebuilt from its number. */
export function pingArgs(platform: NodeJS.Platform, address: number): string[] {
  const ip = formatIpv4(address);
  if (platform === 'win32') return ['-n', '1', '-w', String(PING_TIMEOUT_MS), ip];
  // macOS takes the wait in milliseconds, Linux (iputils and BusyBox) in whole seconds.
  if (platform === 'darwin') return ['-n', '-c', '1', '-W', String(PING_TIMEOUT_MS), ip];
  return ['-n', '-c', '1', '-W', String(Math.max(1, Math.round(PING_TIMEOUT_MS / 1000))), ip];
}

/** Round trip from the reply line, or null. Looks for "=1.23 ms" or "<1ms", not localized words. */
export function parsePingRtt(stdout: string): number | null {
  for (const line of stdout.split(/\r?\n/)) {
    if (!/ttl[=:]/i.test(line)) continue;
    const match = /[=<]\s*(\d+(?:\.\d+)?)\s*ms/i.exec(line);
    if (match) return Number(match[1]);
  }
  return null;
}

/**
 * Whether the echo got a reply, judged by the exit code. Windows also exits
 * with 0 when a router answers "destination unreachable", so there a reply
 * line must carry a TTL, which Windows prints as "TTL=" in every language.
 */
export function pingAnswered(
  platform: NodeJS.Platform,
  code: number | null,
  stdout: string,
): boolean {
  if (code !== 0) return false;
  return platform !== 'win32' || /TTL=/i.test(stdout);
}

export interface PingResult {
  readonly alive: boolean;
  readonly rttMs: number | null;
}

export type Pinger = (address: number, signal: AbortSignal) => Promise<PingResult>;

/**
 * Finds the OS ping once. Null when there is none (some sandboxes), and the
 * scan then finds hosts with TCP connects only.
 */
export async function createPinger(
  run: CommandRunner,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  find: (paths: readonly string[]) => Promise<string | null> = firstExecutable,
): Promise<Pinger | null> {
  const path = await find(pingCandidates(platform, env));
  if (path === null) return null;
  return async (address, signal) => {
    const started = performance.now();
    const output = await run(path, pingArgs(platform, address), {
      timeoutMs: COMMAND_LIMIT_MS,
      signal,
    });
    if (!pingAnswered(platform, output.code, output.stdout)) return { alive: false, rttMs: null };
    const rtt = parsePingRtt(output.stdout) ?? performance.now() - started;
    return { alive: true, rttMs: Math.round(rtt * 100) / 100 };
  };
}
