/// <reference lib="webworker" />
import { createWorkerHandler, type WorkerRequest } from './tree-worker-core';

const handle = createWorkerHandler((message, transfer) => self.postMessage(message, transfer));
self.onmessage = (event: MessageEvent<WorkerRequest>) => handle(event.data);
