import { parentPort } from 'node:worker_threads';
import { handleRequest, type WorkerRequest } from './worker-logic';

/**
 * Entry of the matching worker thread. A user's regular expression can take
 * exponential time, so it runs here where main can end it on a timeout.
 */
parentPort?.on('message', (request: WorkerRequest) => {
  parentPort?.postMessage(handleRequest(request));
});
