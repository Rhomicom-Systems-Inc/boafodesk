import type { RunnerPort } from './serve';

/**
 * Message the speed-runner preload posts to the page, carrying the port main
 * sent. A context-isolated preload cannot hand a MessagePort over the context
 * bridge, so it uses window.postMessage, as Electron's docs show.
 */
export const RUNNER_PORT_MESSAGE = 'kentedesk-speed-runner-port';

/** How the page gets its port from main. */
export interface RunnerBridge {
  /** Resolves with the port main sent to this page. */
  port(): Promise<RunnerPort>;
}

/** The bridge for a page whose preload posts the port to the window. */
export function windowPortBridge(target: Window): RunnerBridge {
  const port = new Promise<RunnerPort>((resolve) => {
    const onMessage = (event: MessageEvent): void => {
      // Only the preload, which shares this window, posts with a port.
      if (event.source !== target || event.data !== RUNNER_PORT_MESSAGE) return;
      const [received] = event.ports;
      if (!received) return;
      target.removeEventListener('message', onMessage);
      resolve(received);
    };
    target.addEventListener('message', onMessage);
  });
  return { port: () => port };
}
