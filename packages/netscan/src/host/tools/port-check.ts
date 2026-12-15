import { Socket } from 'node:net';
import type { PortCheckResult } from '@boafodesk/contracts';
import type { ResolvedTarget } from './resolve';

/** How long one connect waits. */
export const PORT_TIMEOUT_MS = 3_000;
/** Connects in flight at once. */
export const PORT_CONCURRENCY = 10;

export type PortConnector = (
  address: string,
  port: number,
  signal: AbortSignal,
) => Promise<PortCheckResult>;

const round = (ms: number): number => Math.round(ms * 100) / 100;

/** Opens a TCP connection and closes it at once. Never sends data. */
export const connectPort: PortConnector = (address, port, signal) =>
  new Promise((resolve) => {
    const started = performance.now();
    const socket = new Socket();
    let settled = false;
    const finish = (result: Omit<PortCheckResult, 'port'>): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      socket.destroy();
      resolve({ port, ...result });
    };
    const onAbort = (): void => finish({ state: 'timeout', ms: null, code: null });
    const timer = setTimeout(
      () => finish({ state: 'timeout', ms: null, code: null }),
      PORT_TIMEOUT_MS,
    );
    signal.addEventListener('abort', onAbort, { once: true });
    socket.once('connect', () =>
      finish({ state: 'open', ms: round(performance.now() - started), code: null }),
    );
    socket.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ECONNREFUSED') {
        finish({ state: 'closed', ms: round(performance.now() - started), code: null });
        return;
      }
      const code = /^[A-Z0-9_]{1,32}$/.test(error.code ?? '') ? (error.code as string) : null;
      finish({ state: 'error', ms: null, code });
    });
    socket.connect({ host: address, port });
  });

/** Checks each port, PORT_CONCURRENCY at a time, and reports each as it ends. */
export async function runPortCheck(
  target: ResolvedTarget,
  ports: readonly number[],
  signal: AbortSignal,
  report: (result: PortCheckResult) => void,
  connect: PortConnector = connectPort,
): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < ports.length) {
      signal.throwIfAborted();
      const port = ports[next] as number;
      next += 1;
      const result = await connect(target.address, port, signal);
      signal.throwIfAborted();
      report(result);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(PORT_CONCURRENCY, ports.length) }, () => worker()),
  );
}
