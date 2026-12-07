import { EventEmitter } from 'node:events';
import type { WorkerLike } from './match-runner';
import { handleRequest, type WorkerRequest } from './worker-logic';

/** A worker that runs the real logic on the calling thread. For tests only. */
export function createInProcessWorker(): WorkerLike {
  const events = new EventEmitter();
  return {
    postMessage(message: WorkerRequest) {
      setImmediate(() => events.emit('message', handleRequest(message)));
    },
    on(event: string, listener: (...args: unknown[]) => void) {
      events.on(event, listener);
      return events;
    },
    terminate: () => Promise.resolve(0),
  } as unknown as WorkerLike;
}
