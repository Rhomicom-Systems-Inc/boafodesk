/// <reference lib="webworker" />
// The lockdown comes first so it runs before any other module in the worker.
import './worker-lockdown';
import { createWorkerHandler, type WorkerRequest } from './tree-worker-core';

const handle = createWorkerHandler((message, transfer) => self.postMessage(message, transfer));
self.onmessage = (event: MessageEvent<WorkerRequest>) => handle(event.data);
