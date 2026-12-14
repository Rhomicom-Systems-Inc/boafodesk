import type { SpeedProviderId } from '@boafodesk/contracts';
import type { RunnerEvent } from '../runner/protocol';

export type RunnerProgress = Omit<Extract<RunnerEvent, { type: 'progress' }>, 'type' | 'testId'>;
export type RunnerResult = Omit<Extract<RunnerEvent, { type: 'result' }>, 'type' | 'testId'>;

export interface RunnerTestSpec {
  readonly testId: string;
  readonly provider: SpeedProviderId;
  /** Required for "librespeed". */
  readonly libreSpeedUrl?: string;
  /** Look up the public IP the test used (speed.recordPublicIp). */
  readonly recordPublicIp?: boolean;
}

/**
 * Runs full speed tests in the hidden test page. One test at a time. The
 * speed main module uses this; runner-window.ts implements it.
 */
export interface SpeedTestRunner {
  /**
   * Runs one test. Rejects with an Error whose message is safe to show, or
   * with an AbortError when `signal` aborts.
   */
  run(
    spec: RunnerTestSpec,
    onProgress: (progress: RunnerProgress) => void,
    signal: AbortSignal,
  ): Promise<RunnerResult>;
  /** Closes the page. Called at shutdown. */
  dispose(): Promise<void>;
}
