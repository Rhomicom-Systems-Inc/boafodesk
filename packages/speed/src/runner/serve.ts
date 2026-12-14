import { runnerRequestSchema, type RunnerEvent, type RunnerRequest } from './protocol';
import {
  cleanIp,
  cleanNumber,
  isAbortError,
  SafeError,
  type ProviderProgress,
  type SpeedProvider,
} from './providers/types';

/** At most five progress messages a second, plus one at each phase change. */
export const PROGRESS_INTERVAL_MS = 200;

export const SERVE_MESSAGES = {
  busy: 'A speed test is already running.',
  failed: 'The speed test failed.',
} as const;

/** The parts of a MessagePort the runner uses. */
export interface RunnerPort {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage(message: RunnerEvent): void;
  start?(): void;
}

export type RunRequest = Extract<RunnerRequest, { type: 'run' }>;

/** Builds the provider for one run. Throws a SafeError when it cannot run. */
export type ProviderFactory = (request: RunRequest) => SpeedProvider;

export interface ServeOptions {
  readonly now?: () => number;
  readonly logError?: (message: string, error: unknown) => void;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function safeMessage(error: unknown): string {
  return error instanceof SafeError ? error.message.slice(0, 1024) : SERVE_MESSAGES.failed;
}

/**
 * Answers run and cancel requests on the port: one test at a time, progress
 * throttled, and only short, safe error messages.
 */
export function serveRunner(
  port: RunnerPort,
  createProvider: ProviderFactory,
  options: ServeOptions = {},
): void {
  const now = options.now ?? (() => performance.now());
  const logError = options.logError ?? ((message, error) => console.error(message, error));
  let active: { testId: string; controller: AbortController } | null = null;

  const post = (event: RunnerEvent): void => port.postMessage(event);

  const run = async (request: RunRequest): Promise<void> => {
    const { testId } = request;
    if (active) {
      post({ type: 'error', testId, message: SERVE_MESSAGES.busy });
      return;
    }
    const controller = new AbortController();
    active = { testId, controller };
    let lastPhase: string | null = null;
    let lastAt = -Infinity;

    const onProgress = (progress: ProviderProgress): void => {
      if (controller.signal.aborted) return;
      const at = now();
      if (progress.phase === lastPhase && at - lastAt < PROGRESS_INTERVAL_MS) return;
      lastPhase = progress.phase;
      lastAt = at;
      post({
        type: 'progress',
        testId,
        phase: progress.phase,
        progress: clamp01(progress.progress),
        downloadBps: cleanNumber(progress.downloadBps),
        uploadBps: cleanNumber(progress.uploadBps),
        latencyMs: cleanNumber(progress.latencyMs),
      });
    };

    try {
      onProgress({
        phase: 'starting',
        progress: 0,
        downloadBps: null,
        uploadBps: null,
        latencyMs: null,
      });
      const provider = createProvider(request);
      const result = await provider.run(onProgress, controller.signal);
      if (controller.signal.aborted) return;
      post({
        type: 'result',
        testId,
        downloadBps: cleanNumber(result.downloadBps),
        uploadBps: cleanNumber(result.uploadBps),
        latencyMs: cleanNumber(result.latencyMs),
        jitterMs: cleanNumber(result.jitterMs),
        server: result.server === null ? null : result.server.slice(0, 256),
        publicIp: request.recordPublicIp ? cleanIp(result.publicIp) : null,
      });
    } catch (error) {
      // Main stopped the test and is closing the page: nothing to report.
      if (controller.signal.aborted && isAbortError(error)) return;
      if (!(error instanceof SafeError)) logError('Speed test failed:', error);
      post({ type: 'error', testId, message: safeMessage(error) });
    } finally {
      active = null;
    }
  };

  port.onmessage = (event: MessageEvent) => {
    const parsed = runnerRequestSchema.safeParse(event.data);
    if (!parsed.success) return;
    const request = parsed.data;
    if (request.type === 'run') {
      void run(request);
    } else if (active && active.testId === request.testId) {
      active.controller.abort();
    }
  };
  port.start?.();
  post({ type: 'ready' });
}
