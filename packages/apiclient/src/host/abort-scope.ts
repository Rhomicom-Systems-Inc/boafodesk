import { API_REQUEST_IDLE_TIMEOUT_MS, type ApiError } from '@boafodesk/contracts';
import { ApiFailure, mapTransportError } from './errors';
import type { Clock, Transport, TransportRequest, TransportResponse } from './transport';

/**
 * Cancel and idle timeout for one request or fetch. The request fails with
 * timeout when nothing arrives for API_REQUEST_IDLE_TIMEOUT_MS, and with
 * cancelled when the caller's signal aborts. Every wait on the network goes
 * through race(), so an abort ends it even if the transport is slow to
 * notice.
 */
export class AbortScope {
  private readonly controller = new AbortController();
  private reason: ApiError | null = null;
  private idle: unknown = null;
  private readonly onCancel = (): void => this.abort({ code: 'cancelled' });

  constructor(
    private readonly cancel: AbortSignal,
    private readonly clock: Clock,
    private readonly idleMs: number = API_REQUEST_IDLE_TIMEOUT_MS,
  ) {
    if (cancel.aborted) this.onCancel();
    else cancel.addEventListener('abort', this.onCancel, { once: true });
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /** Restarts the idle timer: call it whenever bytes or a response arrive. */
  touch(): void {
    if (this.idle !== null) this.clock.clearTimeout(this.idle);
    this.idle = this.clock.setTimeout(
      () => this.abort({ code: 'timeout', afterMs: this.idleMs }),
      this.idleMs,
    );
  }

  /** Sends through the transport. A response that arrives after an abort is discarded. */
  send(transport: Transport, request: TransportRequest): Promise<TransportResponse> {
    const sent = transport.send(request, this.signal);
    sent.then(
      (response) => {
        if (this.signal.aborted) response.discard();
      },
      () => undefined,
    );
    return this.race(sent);
  }

  /** Waits for promise, or rejects as soon as the scope is aborted. */
  race<T>(promise: Promise<T>): Promise<T> {
    if (this.signal.aborted) return Promise.reject(new Error('aborted'));
    return new Promise<T>((resolve, reject) => {
      const onAbort = (): void => reject(new Error('aborted'));
      this.signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        (value) => {
          this.signal.removeEventListener('abort', onAbort);
          resolve(value);
        },
        (error: unknown) => {
          this.signal.removeEventListener('abort', onAbort);
          reject(error);
        },
      );
    });
  }

  /** Fails the scope with error and aborts the transport. The first reason wins. */
  abort(error: ApiError): void {
    if (this.reason !== null) return;
    this.reason = error;
    this.controller.abort();
  }

  /** The contract error for something thrown inside the scope. */
  failure(error: unknown, url: string): ApiFailure {
    if (this.reason !== null) return new ApiFailure(this.reason);
    if (error instanceof ApiFailure) return error;
    return new ApiFailure(mapTransportError(error, url));
  }

  dispose(): void {
    if (this.idle !== null) this.clock.clearTimeout(this.idle);
    this.idle = null;
    this.cancel.removeEventListener('abort', this.onCancel);
  }
}
