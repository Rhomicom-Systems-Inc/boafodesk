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

/** A non-negative finite number, or null. */
export function cleanNumber(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

/** A positive finite number, or null: a speed of zero means nothing was measured. */
export function cleanRate(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}
