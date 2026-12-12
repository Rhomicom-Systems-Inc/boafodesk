/**
 * The network layer api-host drives. One call sends one HTTP request and
 * never follows a redirect: a 3xx comes back as a response, and the caller
 * decides what to do with it. The real one wraps Electron's net; tests use
 * fakes or a node:http adapter.
 */

export interface TransportRequest {
  method: string;
  url: string;
  /** Name and value pairs, in order. */
  headers: ReadonlyArray<readonly [string, string]>;
  /** UTF-8 body text, or null for none. */
  body: string | null;
}

export interface TransportResponse {
  status: number;
  statusText: string;
  /** Name and value pairs as they arrived. */
  headers: Array<[string, string]>;
  /**
   * The decoded body. It is read with backpressure: the transport delivers
   * the next chunk only when the consumer asks for it.
   */
  body: AsyncIterable<Uint8Array>;
  /** Stops reading and releases the connection. Safe to call more than once. */
  discard(): void;
}

export interface Transport {
  /**
   * Sends a request. Rejects with an Error whose message is the network
   * error (e.g. "net::ERR_CONNECTION_REFUSED"). Aborting the signal stops the
   * request and its body.
   */
  send(request: TransportRequest, signal: AbortSignal): Promise<TransportResponse>;
}

/** Timers and a clock, injected so tests control time. */
export interface Clock {
  now(): number;
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const realClock: Clock = {
  now: () => performance.now(),
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};
