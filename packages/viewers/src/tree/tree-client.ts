import TreeWorkerConstructor from './tree-worker?worker';
import type { TreeFormat, TreeParseResult } from './tree-model';
import type { WorkerRequest, WorkerResponse } from './tree-worker-core';

export interface ParseRequest {
  readonly format: TreeFormat;
  readonly allowComments: boolean;
}

/** One parse of one file, in a worker of its own. */
export interface TreeParseJob {
  /** Hands over the next piece of the file, in order. The piece is moved, not copied, when it can be. */
  push(data: Uint8Array): void;
  /** Parses what was pushed. Rejects if the worker fails. */
  parse(request: ParseRequest): Promise<TreeParseResult>;
  /** Ends the worker at once, even in the middle of a parse. The pending parse never settles. */
  cancel(): void;
}

/** Starts a job for a file of `size` bytes. */
export type TreeParseJobFactory = (size: number) => TreeParseJob;

/**
 * A job in a dedicated worker built from the app's own files, as pdf.js's is.
 * The worker ends with the job, so the memory of a large parse goes back to the
 * window as soon as the tree has arrived.
 */
export const createWorkerJob: TreeParseJobFactory = (size) => {
  const worker = new TreeWorkerConstructor({ name: 'tree-parser' });
  const send = (request: WorkerRequest, transfer: Transferable[] = []): void =>
    worker.postMessage(request, transfer);
  send({ type: 'begin', size });
  return {
    push: (data) => {
      const whole = data.byteOffset === 0 && data.byteLength === data.buffer.byteLength;
      const piece = whole ? data : data.slice();
      send({ type: 'chunk', data: piece }, [piece.buffer]);
    },
    parse: (request) =>
      new Promise<TreeParseResult>((resolve, reject) => {
        worker.onmessage = (event: MessageEvent<WorkerResponse>) => {
          worker.terminate();
          if (event.data.type === 'result') resolve(event.data.result);
          else reject(new Error(event.data.message));
        };
        worker.onerror = (event) => {
          worker.terminate();
          reject(new Error(event.message || 'The parser stopped.'));
        };
        send({ type: 'parse', ...request });
      }),
    cancel: () => worker.terminate(),
  };
};
