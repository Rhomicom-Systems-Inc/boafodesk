import { isIP } from 'node:net';
import type {
  SpeedProviderId,
  SpeedResult,
  SpeedTestStatus,
  SpeedTrigger,
} from '@boafodesk/contracts';
import type { RunnerProgress, SpeedTestRunner } from './runner-api';
import type { NewResult } from './store';

export interface TestRunsDeps {
  readonly runner: () => SpeedTestRunner;
  readonly newId: () => string;
  readonly now: () => number;
  /** Required for "librespeed". */
  readonly libreSpeedUrl: () => string;
  /** speed.recordPublicIp, read when each test starts. */
  readonly recordPublicIp: () => boolean;
  /** Network id to store the result under, found when the test starts. */
  readonly networkId: () => Promise<string>;
  readonly save: (result: NewResult) => SpeedResult;
  readonly onStatus: (status: SpeedTestStatus) => void;
  readonly onResult: (result: SpeedResult) => void;
}

const isAbort = (error: unknown, signal: AbortSignal): boolean =>
  signal.aborted || (error instanceof Error && error.name === 'AbortError');

/** Runs one full test at a time and reports its progress. */
export class TestRuns {
  private current: { status: SpeedTestStatus; controller: AbortController } | null = null;

  constructor(private readonly deps: TestRunsDeps) {}

  get busy(): boolean {
    return this.current !== null;
  }

  status(): SpeedTestStatus | null {
    return this.current?.status ?? null;
  }

  /**
   * Starts a test and returns its id at once. The caller checks consent and
   * availability. Throws when a test is already running.
   */
  start(provider: SpeedProviderId, trigger: SpeedTrigger, networkId?: string): string {
    if (this.current) throw new Error('A speed test is already running');
    const testId = this.deps.newId();
    const controller = new AbortController();
    const status: SpeedTestStatus = {
      testId,
      provider,
      trigger,
      phase: 'starting',
      progress: 0,
      downloadBps: null,
      uploadBps: null,
      latencyMs: null,
    };
    this.current = { status, controller };
    this.deps.onStatus(status);
    void this.run(testId, provider, trigger, controller.signal, networkId);
    return testId;
  }

  /** Ignores ids of tests that are not running. */
  cancel(testId: string): void {
    if (this.current?.status.testId === testId) this.current.controller.abort();
  }

  cancelAll(): void {
    this.current?.controller.abort();
  }

  private update(testId: string, change: Partial<SpeedTestStatus>): void {
    const current = this.current;
    if (!current || current.status.testId !== testId) return;
    current.status = { ...current.status, ...change };
    this.deps.onStatus(current.status);
  }

  /** Ends the test with a last status, after which status() is null. */
  private finish(testId: string, change: Partial<SpeedTestStatus>): void {
    this.update(testId, change);
    if (this.current?.status.testId === testId) this.current = null;
  }

  private async run(
    testId: string,
    provider: SpeedProviderId,
    trigger: SpeedTrigger,
    signal: AbortSignal,
    knownNetworkId: string | undefined,
  ): Promise<void> {
    const startedAt = Math.round(this.deps.now());
    try {
      const networkId = knownNetworkId ?? (await this.deps.networkId());
      if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
      const url = this.deps.libreSpeedUrl();
      const recordPublicIp = this.deps.recordPublicIp();
      const outcome = await this.deps
        .runner()
        .run(
          {
            testId,
            provider,
            ...(provider === 'librespeed' ? { libreSpeedUrl: url } : {}),
            ...(recordPublicIp ? { recordPublicIp: true } : {}),
          },
          (progress: RunnerProgress) => {
            const before = this.current?.status;
            this.update(testId, {
              phase: progress.phase,
              progress: progress.progress,
              downloadBps: progress.downloadBps ?? before?.downloadBps ?? null,
              uploadBps: progress.uploadBps ?? before?.uploadBps ?? null,
              latencyMs: progress.latencyMs ?? before?.latencyMs ?? null,
            });
          },
          signal,
        )
        .catch((error: unknown) => {
          if (isAbort(error, signal) || !(error instanceof Error)) throw error;
          throw new RunnerError(error.message);
        });
      const result = this.deps.save({
        startedAt,
        provider,
        networkId,
        trigger,
        downloadBps: outcome.downloadBps,
        uploadBps: outcome.uploadBps,
        latencyMs: outcome.latencyMs,
        jitterMs: outcome.jitterMs,
        server: outcome.server,
        // The page is checked again: only a real address, and only when asked for.
        publicIp:
          recordPublicIp && outcome.publicIp !== null && isIP(outcome.publicIp) !== 0
            ? outcome.publicIp
            : null,
      });
      this.finish(testId, {
        phase: 'done',
        progress: 1,
        downloadBps: result.downloadBps,
        uploadBps: result.uploadBps,
        latencyMs: result.latencyMs,
        resultId: result.id,
      });
      this.deps.onResult(result);
    } catch (error) {
      if (isAbort(error, signal)) {
        this.finish(testId, { phase: 'cancelled' });
        return;
      }
      // The runner's messages are written to be shown. Anything else (the
      // database, the network probe) stays in the log and the UI shows its own text.
      const fromRunner = error instanceof RunnerError && error.message !== '';
      if (!fromRunner) {
        console.error('speed: test failed:', error instanceof Error ? error.message : error);
      }
      this.finish(testId, {
        phase: 'error',
        ...(fromRunner ? { message: (error as RunnerError).message.slice(0, 1024) } : {}),
      });
    }
  }
}

/** Marks a rejection that came from SpeedTestRunner.run, whose message is safe to show. */
export class RunnerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RunnerError';
  }
}
