import { Socket } from 'node:net';
import { formatIpv4 } from '../shared/ipv4';

export const CONNECT_TIMEOUT_MS = 1_000;

/**
 * How a connect ended. "open" and "refused" both prove the host is there.
 * "denied" is a permission or no-route error from this machine, which is how
 * a blocked local network access shows up. "silent" is a timeout or any other error.
 */
export type ConnectOutcome = 'open' | 'refused' | 'denied' | 'silent';

export interface ConnectResult {
  readonly outcome: ConnectOutcome;
  readonly rttMs: number;
}

export type Connector = (
  address: number,
  port: number,
  signal: AbortSignal,
) => Promise<ConnectResult>;

const DENIED_CODES = new Set(['EPERM', 'EACCES', 'EHOSTUNREACH', 'ENETUNREACH']);

export function classifyConnectError(code: string | undefined): ConnectOutcome {
  if (code === 'ECONNREFUSED') return 'refused';
  if (code !== undefined && DENIED_CODES.has(code)) return 'denied';
  return 'silent';
}

/** Opens a TCP connection and closes it at once. Never sends data. */
export const tcpConnect: Connector = (address, port, signal) =>
  new Promise((resolve) => {
    const started = performance.now();
    const socket = new Socket();
    let settled = false;
    const finish = (outcome: ConnectOutcome): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      socket.destroy();
      resolve({ outcome, rttMs: Math.round((performance.now() - started) * 100) / 100 });
    };
    const onAbort = (): void => finish('silent');
    const timer = setTimeout(() => finish('silent'), CONNECT_TIMEOUT_MS);
    signal.addEventListener('abort', onAbort, { once: true });
    socket.once('connect', () => finish('open'));
    socket.once('error', (error: NodeJS.ErrnoException) =>
      finish(classifyConnectError(error.code)),
    );
    socket.connect({ host: formatIpv4(address), port });
  });
