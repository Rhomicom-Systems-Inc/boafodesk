import type { RemoteFs, RemoteHostExtension, TransferJob } from '@boafodesk/contracts';
import { createTransferEngine } from '../engine';
import { engineEventSchema, type EngineEvent, type EngineRequest, type FsCall } from '../protocol';

/**
 * Runs the transfer engine in a test as the remote-host process would, and
 * keeps track of what it emits. Every event is checked against
 * engineEventSchema. Failures are collected in `invalidEvents`.
 */
export interface EngineHarness {
  readonly engine: RemoteHostExtension;
  readonly events: EngineEvent[];
  readonly invalidEvents: unknown[];
  /** Latest state of every job, from `queue` events. */
  readonly jobs: Map<string, TransferJob>;
  /** Answer `certificate` events with accept true. Default true. */
  acceptCertificates: boolean;
  send(request: EngineRequest): void;
  /** Sends a `call` and resolves with its value, or rejects with its error. */
  call(connectionId: string, call: FsCall): Promise<unknown>;
  /** Resolves once `predicate` holds, checked after every event. */
  waitFor(predicate: () => boolean, timeoutMs?: number, what?: string): Promise<void>;
  /** Jobs of one batch. */
  batch(batchId: string): TransferJob[];
}

export interface EngineHarnessOptions {
  openSftp?: (connectionId: string) => Promise<RemoteFs>;
  acceptCertificates?: boolean;
  /** Called with every valid event, after the harness has recorded it. */
  onEvent?: (event: EngineEvent) => void;
}

export function createEngineHarness(options: EngineHarnessOptions = {}): EngineHarness {
  const events: EngineEvent[] = [];
  const invalidEvents: unknown[] = [];
  const jobs = new Map<string, TransferJob>();
  const waiters = new Set<() => void>();
  const results = new Map<string, (event: Extract<EngineEvent, { type: 'result' }>) => void>();
  let nextRequest = 0;

  const harness: EngineHarness = {
    engine: null as unknown as RemoteHostExtension,
    events,
    invalidEvents,
    jobs,
    acceptCertificates: options.acceptCertificates ?? true,
    send(request) {
      harness.engine.handle(request, []);
    },
    call(connectionId, call) {
      nextRequest += 1;
      const requestId = `call-${nextRequest}`;
      return new Promise((resolve, reject) => {
        results.set(requestId, (event) => {
          if (event.ok) resolve(event.value);
          else reject(new Error(event.error));
        });
        harness.send({ type: 'call', requestId, connectionId, call });
      });
    },
    waitFor(predicate, timeoutMs = 30_000, what = 'condition') {
      if (predicate()) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const check = (): void => {
          if (!predicate()) return;
          clearTimeout(timer);
          waiters.delete(check);
          resolve();
        };
        const timer = setTimeout(() => {
          waiters.delete(check);
          reject(new Error(`Timed out waiting for ${what}`));
        }, timeoutMs);
        waiters.add(check);
      });
    },
    batch(batchId) {
      return [...jobs.values()].filter((job) => job.batchId === batchId);
    },
  };

  const emit = (raw: unknown): void => {
    const parsed = engineEventSchema.safeParse(raw);
    if (!parsed.success) {
      invalidEvents.push(raw);
      return;
    }
    const event = parsed.data;
    events.push(event);
    if (event.type === 'queue') {
      if (event.snapshot) jobs.clear();
      for (const job of event.jobs) jobs.set(job.jobId, job);
      for (const id of event.removed) jobs.delete(id);
    } else if (event.type === 'certificate') {
      const accept = harness.acceptCertificates;
      queueMicrotask(() =>
        harness.send({ type: 'certificateReply', requestId: event.requestId, accept }),
      );
    } else if (event.type === 'result') {
      const settle = results.get(event.requestId);
      results.delete(event.requestId);
      settle?.(event);
    }
    options.onEvent?.(event);
    for (const waiter of [...waiters]) waiter();
  };

  (harness as { engine: RemoteHostExtension }).engine = createTransferEngine({
    emit,
    openSftp: options.openSftp ?? (() => Promise.reject(new Error('No SSH connection'))),
    openTunnel: () => Promise.reject(new Error('No SSH connection')),
  });
  return harness;
}
