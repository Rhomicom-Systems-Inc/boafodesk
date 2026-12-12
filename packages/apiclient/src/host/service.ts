import type { ApiHostEvent, ApiHostRequest } from '../shared/api-host-protocol';
import { ApiFailure } from './errors';
import { runFetch } from './fetch-job';
import { runRequest, type RequestDeps } from './request-job';

/**
 * The api-host side: runs requests and spec fetches, each with its own
 * cancel, and posts their outcome to main. The transport, spool files and
 * clock are passed in, so tests run it without Electron.
 */
export class ApiHostService {
  private readonly requests = new Map<
    string,
    { controller: AbortController; done: Promise<void> }
  >();
  private readonly fetches = new Map<
    string,
    { controller: AbortController; done: Promise<void> }
  >();

  constructor(
    private readonly post: (event: ApiHostEvent) => void,
    private readonly deps: RequestDeps,
  ) {}

  handle(request: ApiHostRequest): void {
    switch (request.type) {
      case 'request:start':
        this.startRequest(request);
        break;
      case 'request:cancel':
        this.requests.get(request.requestId)?.controller.abort();
        break;
      case 'fetch:start':
        this.startFetch(request);
        break;
      case 'fetch:cancel':
        this.fetches.get(request.fetchId)?.controller.abort();
        break;
      case 'shutdown':
        break;
    }
  }

  /** Cancels everything running and waits for it to end. */
  async shutdown(): Promise<void> {
    const running = [...this.requests.values(), ...this.fetches.values()];
    for (const job of running) job.controller.abort();
    await Promise.all(running.map((job) => job.done));
  }

  private startRequest(request: Extract<ApiHostRequest, { type: 'request:start' }>): void {
    const { requestId } = request;
    if (this.requests.has(requestId)) {
      this.post({
        type: 'request:failed',
        requestId,
        error: { code: 'network', message: 'A request with this id is already running' },
      });
      return;
    }
    const controller = new AbortController();
    const done = runRequest(
      request.request,
      request.spool,
      this.deps,
      controller.signal,
      (receivedBytes, contentLength) =>
        this.post({ type: 'request:progress', requestId, receivedBytes, contentLength }),
    )
      .then(
        (response) => this.post({ type: 'request:done', requestId, response }),
        (error: unknown) => this.post({ type: 'request:failed', requestId, error: toError(error) }),
      )
      .finally(() => this.requests.delete(requestId));
    this.requests.set(requestId, { controller, done });
  }

  private startFetch(request: Extract<ApiHostRequest, { type: 'fetch:start' }>): void {
    const { fetchId } = request;
    if (this.fetches.has(fetchId)) {
      this.post({
        type: 'fetch:failed',
        fetchId,
        error: { code: 'network', message: 'A fetch with this id is already running' },
      });
      return;
    }
    const controller = new AbortController();
    const done = runFetch(
      request.url,
      request.allowedOrigins,
      request.maxBytes,
      this.deps,
      controller.signal,
    )
      .then(
        (result) => this.post({ type: 'fetch:done', fetchId, ...result }),
        (error: unknown) => this.post({ type: 'fetch:failed', fetchId, error: toError(error) }),
      )
      .finally(() => this.fetches.delete(fetchId));
    this.fetches.set(fetchId, { controller, done });
  }
}

function toError(error: unknown): ApiFailure['error'] {
  if (error instanceof ApiFailure) return error.error;
  console.error('api-host: internal error:', error instanceof Error ? error.name : 'unknown');
  return { code: 'network', message: 'Internal error in api-host' };
}
