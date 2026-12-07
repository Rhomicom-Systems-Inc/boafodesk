export * from './protocol';

/** The bridge the speed-runner preload exposes on window.kentedeskSpeedRunner. */
export interface RunnerBridge {
  /** Resolves with the port main sent to this page. */
  port(): Promise<MessagePort>;
}

/** Entry of the hidden test page. Answers run and cancel requests on the port. */
export function startRunner(_bridge: RunnerBridge): void {}
