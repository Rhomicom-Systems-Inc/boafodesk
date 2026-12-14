import { runnerEventSchema, type RunnerRequest } from '../runner/protocol';
import type { RunnerProgress, RunnerResult, RunnerTestSpec, SpeedTestRunner } from './runner-api';

/** How long the page may take to answer "ready" after it got its port. */
export const READY_TIMEOUT_MS = 15_000;
/** Longest a whole test may run before main stops it. */
export const TEST_TIMEOUT_MS = 120_000;

/** Messages main shows when the page itself fails. Safe to show the user. */
export const RUNNER_MESSAGES = {
  busy: 'A speed test is already running.',
  closed: 'Speed tests are not available while the app is closing.',
  loadFailed: 'The speed test could not start.',
  notReady: 'The speed test did not start in time.',
  timeout: 'The speed test took too long and was stopped.',
  gone: 'The speed test stopped unexpectedly.',
  invalid: 'The speed test failed.',
} as const;

/** Callbacks the page calls while it is open. */
export interface RunnerPageEvents {
  /** A message from the page's port, not yet validated. */
  message(data: unknown): void;
  /** The page crashed or was closed by something other than destroy(). */
  gone(): void;
}

/** One open test page, connected by its port. */
export interface RunnerPageHandle {
  post(message: RunnerRequest): void;
  /** Closes the port and the page. Safe to call more than once. */
  destroy(): void;
}

/**
 * Opens a fresh page for one test and hands it its port. Resolves once the page
 * has loaded and the port was sent; rejects when the page could not load.
 */
export type OpenRunnerPage = (
  spec: RunnerTestSpec,
  events: RunnerPageEvents,
) => Promise<RunnerPageHandle>;

export interface RunnerControllerDeps {
  readonly openPage: OpenRunnerPage;
  readonly setTimeout?: (callback: () => void, ms: number) => unknown;
  readonly clearTimeout?: (handle: unknown) => void;
  readonly readyTimeoutMs?: number;
  readonly testTimeoutMs?: number;
  /** Where unexpected internal errors go. Never shown to the user. */
  readonly logError?: (message: string, error: unknown) => void;
}

function abortError(): Error {
  const error = new Error('The speed test was cancelled.');
  error.name = 'AbortError';
  return error;
}

/**
 * Runs each test in its own page: opens it, waits for "ready", sends "run",
 * forwards progress, and closes the page when the test ends in any way.
 */
export function createRunnerController(deps: RunnerControllerDeps): SpeedTestRunner {
  const setTimer = deps.setTimeout ?? ((callback, ms) => setTimeout(callback, ms));
  const clearTimer =
    deps.clearTimeout ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const readyTimeoutMs = deps.readyTimeoutMs ?? READY_TIMEOUT_MS;
  const testTimeoutMs = deps.testTimeoutMs ?? TEST_TIMEOUT_MS;
  const logError = deps.logError ?? ((message, error) => console.error(message, error));

  let stopActive: ((error: Error) => void) | null = null;
  let disposed = false;

  function run(
    spec: RunnerTestSpec,
    onProgress: (progress: RunnerProgress) => void,
    signal: AbortSignal,
  ): Promise<RunnerResult> {
    if (disposed) return Promise.reject(new Error(RUNNER_MESSAGES.closed));
    if (signal.aborted) return Promise.reject(abortError());
    if (stopActive) return Promise.reject(new Error(RUNNER_MESSAGES.busy));

    return new Promise<RunnerResult>((resolve, reject) => {
      let page: RunnerPageHandle | null = null;
      let settled = false;
      let readyReceived = false;
      let started = false;
      let readyTimer: unknown = null;

      const finish = (outcome: { result: RunnerResult } | { error: Error }): void => {
        if (settled) return;
        settled = true;
        stopActive = null;
        if (readyTimer !== null) clearTimer(readyTimer);
        clearTimer(testTimer);
        signal.removeEventListener('abort', onAbort);
        if (page) {
          // Lets the page stop its own work before it goes away.
          if (started && !('result' in outcome)) {
            try {
              page.post({ type: 'cancel', testId: spec.testId });
            } catch (error) {
              logError('Could not send cancel to the speed test page:', error);
            }
          }
          page.destroy();
        }
        if ('result' in outcome) resolve(outcome.result);
        else reject(outcome.error);
      };
      const fail = (message: string): void => finish({ error: new Error(message) });

      const maybeStart = (): void => {
        if (settled || started || !page || !readyReceived) return;
        started = true;
        if (readyTimer !== null) {
          clearTimer(readyTimer);
          readyTimer = null;
        }
        page.post({
          type: 'run',
          testId: spec.testId,
          provider: spec.provider,
          ...(spec.libreSpeedUrl !== undefined ? { libreSpeedUrl: spec.libreSpeedUrl } : {}),
          ...(spec.recordPublicIp ? { recordPublicIp: true } : {}),
        });
      };

      const onMessage = (data: unknown): void => {
        if (settled) return;
        const parsed = runnerEventSchema.safeParse(data);
        if (!parsed.success) {
          logError('The speed test page sent an invalid message:', parsed.error.issues);
          fail(RUNNER_MESSAGES.invalid);
          return;
        }
        const event = parsed.data;
        if (event.type === 'ready') {
          readyReceived = true;
          maybeStart();
          return;
        }
        if (event.testId !== spec.testId) return;
        switch (event.type) {
          case 'progress': {
            onProgress({
              phase: event.phase,
              progress: event.progress,
              downloadBps: event.downloadBps,
              uploadBps: event.uploadBps,
              latencyMs: event.latencyMs,
            });
            return;
          }
          case 'result': {
            finish({
              result: {
                downloadBps: event.downloadBps,
                uploadBps: event.uploadBps,
                latencyMs: event.latencyMs,
                jitterMs: event.jitterMs,
                server: event.server,
                publicIp: event.publicIp,
              },
            });
            return;
          }
          case 'error':
            fail(event.message);
            return;
        }
      };

      const onAbort = (): void => finish({ error: abortError() });
      signal.addEventListener('abort', onAbort, { once: true });
      stopActive = (error) => finish({ error });

      const testTimer = setTimer(() => fail(RUNNER_MESSAGES.timeout), testTimeoutMs);

      deps
        .openPage(spec, {
          message: onMessage,
          gone: () => fail(RUNNER_MESSAGES.gone),
        })
        .then(
          (handle) => {
            if (settled) {
              handle.destroy();
              return;
            }
            page = handle;
            readyTimer = setTimer(() => {
              readyTimer = null;
              if (!started) fail(RUNNER_MESSAGES.notReady);
            }, readyTimeoutMs);
            maybeStart();
          },
          (error: unknown) => {
            logError('Could not open the speed test page:', error);
            fail(RUNNER_MESSAGES.loadFailed);
          },
        );
    });
  }

  return {
    run,
    dispose() {
      disposed = true;
      stopActive?.(abortError());
      return Promise.resolve();
    },
  };
}
