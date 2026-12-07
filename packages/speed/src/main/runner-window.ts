import type { SpeedTestRunner } from './runner-api';

export interface RunnerWindowOptions {
  /** Absolute path of the built speed-runner.html, or the dev server URL of it. */
  readonly page:
    | { readonly kind: 'file'; readonly path: string }
    | { readonly kind: 'url'; readonly url: string };
  /** Absolute path of the built speed-runner preload. */
  readonly preloadPath: string;
}

/** Runs tests in a hidden page owned by main. */
export function createRunnerWindow(_options: RunnerWindowOptions): SpeedTestRunner {
  return {
    run: () => Promise.reject(new Error('Speed tests are not available yet.')),
    dispose: () => Promise.resolve(),
  };
}
