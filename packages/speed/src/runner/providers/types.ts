import type { z } from 'zod';
import type { runnerPhaseSchema } from '../protocol';

export type RunnerPhase = z.infer<typeof runnerPhaseSchema>;

export interface ProviderProgress {
  readonly phase: RunnerPhase;
  /** 0 to 1 across the whole test. */
  readonly progress: number;
  readonly downloadBps: number | null;
  readonly uploadBps: number | null;
  readonly latencyMs: number | null;
}

export interface ProviderResult {
  readonly downloadBps: number | null;
  readonly uploadBps: number | null;
  readonly latencyMs: number | null;
  readonly jitterMs: number | null;
  /** A label for the server, e.g. a city or host name. */
  readonly server: string | null;
  /** The public IP address the provider saw, or null when not looked up or not found. */
  readonly publicIp: string | null;
}

/** One speed test provider. One instance runs one test. */
export interface SpeedProvider {
  /**
   * Runs the test. Rejects with a SafeError for failures the user should see,
   * or with an AbortError when `signal` aborts.
   */
  run(
    onProgress: (progress: ProviderProgress) => void,
    signal: AbortSignal,
  ): Promise<ProviderResult>;
}

/** An error whose message is written for the user and safe to send to main. */
export class SafeError extends Error {
  override readonly name = 'SafeError';
}

export function abortError(): Error {
  const error = new Error('The speed test was cancelled.');
  error.name = 'AbortError';
  return error;
}

export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof Error || error instanceof DOMException) &&
    (error as Error).name === 'AbortError'
  );
}

/** How long a public IP lookup may take before the test ends without it. */
export const PUBLIC_IP_TIMEOUT_MS = 5_000;

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const IPV6 = /^[0-9a-f:.]+$/i;

/**
 * The text as an IP address, or null when it does not look like one. A loose
 * check for IPv6: main checks every address again with net.isIP.
 */
export function cleanIp(value: string | null | undefined): string | null {
  const text = value?.trim() ?? '';
  if (IPV4.test(text)) return text;
  if (text.length <= 45 && text.includes(':') && IPV6.test(text)) return text.toLowerCase();
  return null;
}

/**
 * The address part of "host:port" or "[v6]:port", as ndt7 servers report the
 * client. A bare address is returned as it is.
 */
export function ipFromHostPort(value: string | null | undefined): string | null {
  const text = value?.trim() ?? '';
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(text);
  if (bracketed) return cleanIp(bracketed[1]);
  const v4WithPort = /^([\d.]+):\d+$/.exec(text);
  if (v4WithPort) return cleanIp(v4WithPort[1]);
  return cleanIp(text);
}

/** A non-negative finite number, or null. */
export function cleanNumber(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/** A positive finite number, or null: a speed of zero means nothing was measured. */
export function cleanRate(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}
