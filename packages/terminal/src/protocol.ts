/**
 * Messages between main and the pty-host utility process. Main sends
 * requests; the host answers with events. Both sides run our own code, but
 * main still checks the shape of what it receives.
 */
export type HostRequest =
  | {
      type: 'spawn';
      id: string;
      file: string;
      args: string[];
      cwd: string;
      cols: number;
      rows: number;
      env: Record<string, string>;
    }
  | { type: 'write'; id: string; data: string }
  | { type: 'resize'; id: string; cols: number; rows: number }
  | { type: 'kill'; id: string }
  /** Asks which program runs in the foreground. Answered with a 'foreground' event. */
  | { type: 'foreground'; id: string; requestId: string }
  | { type: 'shutdown' };

export type HostEvent =
  | { type: 'spawned'; id: string; pid: number }
  | { type: 'spawnError'; id: string; message: string }
  | { type: 'data'; id: string; data: string }
  | { type: 'exit'; id: string; exitCode: number; signal?: number }
  | { type: 'foreground'; id: string; requestId: string; busy: boolean; name: string | null };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function isHostEvent(value: unknown): value is HostEvent {
  if (!isRecord(value) || typeof value['id'] !== 'string') return false;
  switch (value['type']) {
    case 'spawned':
      return typeof value['pid'] === 'number';
    case 'spawnError':
      return typeof value['message'] === 'string';
    case 'data':
      return typeof value['data'] === 'string';
    case 'exit':
      return (
        typeof value['exitCode'] === 'number' &&
        (value['signal'] === undefined || typeof value['signal'] === 'number')
      );
    case 'foreground':
      return (
        typeof value['requestId'] === 'string' &&
        typeof value['busy'] === 'boolean' &&
        (value['name'] === null || typeof value['name'] === 'string')
      );
    default:
      return false;
  }
}

export function isHostRequest(value: unknown): value is HostRequest {
  if (!isRecord(value)) return false;
  switch (value['type']) {
    case 'shutdown':
      return true;
    case 'kill':
      return typeof value['id'] === 'string';
    case 'write':
      return typeof value['id'] === 'string' && typeof value['data'] === 'string';
    case 'foreground':
      return typeof value['id'] === 'string' && typeof value['requestId'] === 'string';
    case 'resize':
      return (
        typeof value['id'] === 'string' &&
        typeof value['cols'] === 'number' &&
        typeof value['rows'] === 'number'
      );
    case 'spawn':
      return (
        typeof value['id'] === 'string' &&
        typeof value['file'] === 'string' &&
        Array.isArray(value['args']) &&
        typeof value['cwd'] === 'string' &&
        typeof value['cols'] === 'number' &&
        typeof value['rows'] === 'number' &&
        isRecord(value['env'])
      );
    default:
      return false;
  }
}
