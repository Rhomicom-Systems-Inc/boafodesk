import { unlink } from 'node:fs/promises';
import type {
  QueueAction,
  RemoteFs,
  TransferDirection,
  TransferJob,
  TransferJobState,
} from '@boafodesk/contracts';
import { abortError } from './abort';
import { CONNECTION_CLOSED, type Connection } from './connection';
import { expandDownload, expandUpload, type FoundFile } from './expand';
import { Fifo } from './fifo';
import type { EngineEvent } from './protocol';
import { download, PART_SUFFIX, PermanentError, upload, type SourceSnapshot } from './transfer';

/** Least time between two `queue` events: at most 4 per second. */
export const QUEUE_EVENT_INTERVAL_MS = 250;
/** First automatic retry delay. Each further retry doubles it, up to the cap. */
export const RETRY_BASE_MS = 1000;
export const RETRY_CAP_MS = 30_000;
/** The transfer rate is measured over this window. */
const RATE_WINDOW_MS = 3000;
const RATE_SAMPLE_MS = 200;

/**
 * Waits for a transfer session, but gives up at once when the job is paused
 * or cancelled meanwhile. A session that arrives later goes back to the pool.
 */
function acquireUnlessStopped(connection: Connection, signal: AbortSignal): Promise<RemoteFs> {
  return new Promise((resolve, reject) => {
    const onAbort = (): void => reject(abortError(signal));
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    connection.acquire().then(
      (fs) => {
        signal.removeEventListener('abort', onAbort);
        if (signal.aborted) connection.release(fs);
        else resolve(fs);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

export function retryDelay(retryNumber: number): number {
  return Math.min(RETRY_BASE_MS * 2 ** (retryNumber - 1), RETRY_CAP_MS);
}

type StopReason = 'pause' | 'cancel' | 'closed';

/** A job and the engine's bookkeeping for it. Kept small: the queue may hold 100k of them. */
interface JobRecord {
  job: TransferJob;
  /** Fails every attempt with this message (e.g. an unusable name). */
  blocked?: string;
  source?: SourceSnapshot;
  autoRetries: number;
  /** True while the job is in error because its SSH connection closed, so a rebind may move it. */
  lost?: boolean;
  /** A rebind arrived while the job was still stopping: move it to this connection once it stops. */
  moveTo?: string;
  /** True while the id sits in its connection's FIFO. */
  enqueued: boolean;
  controller?: AbortController;
  stop?: { reason: StopReason; message?: string };
  timer?: ReturnType<typeof setTimeout>;
  /** Progress samples while running, for the rate. */
  samples?: Array<[time: number, bytes: number]>;
}

/** A queue:add request whose sources are being walked. */
interface Expansion {
  readonly batchId: string;
  /** The connection the walk runs on, or ran on when the connection was lost. */
  connectionId: string;
  readonly server: string;
  readonly direction: TransferDirection;
  readonly sources: readonly string[];
  readonly targetDir: string;
}

function fileKey(localPath: string, remotePath: string): string {
  return `${localPath}\0${remotePath}`;
}

export interface QueueDeps {
  emit(event: EngineEvent): void;
  /** The connection for an id, or null if it ended. */
  connection(connectionId: string): Connection | null;
  retries(): number;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The transfer queue: one job per file, run first in, first out per
 * connection, within the connection's pool limit.
 */
export class Queue {
  private readonly jobs = new Map<string, JobRecord>();
  private readonly waiting = new Map<string, Fifo<string>>();
  private readonly running = new Map<string, number>();
  private readonly changed = new Set<string>();
  private readonly removed = new Set<string>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private lastFlush = 0;
  private nextId = 0;
  private readonly lifetime = new AbortController();
  /** Walks of queue:add requests that are running, or were cut short by a lost connection. */
  private readonly expansions = new Set<Expansion>();

  constructor(private readonly deps: QueueDeps) {}

  /** Expands the sources in the background and queues one job per file. */
  add(
    batchId: string,
    connection: Connection,
    server: string,
    direction: TransferDirection,
    sources: readonly string[],
    targetDir: string,
  ): Promise<void> {
    const expansion: Expansion = {
      batchId,
      connectionId: connection.id,
      server,
      direction,
      sources,
      targetDir,
    };
    this.expansions.add(expansion);
    return this.expand(expansion, connection, null);
  }

  /**
   * Walks an expansion's sources on a connection. When the connection closes
   * mid-walk the expansion is kept, so a rebind can walk again on the new
   * connection. `existing` then holds the files that already have a job.
   * The cut walk may still be waiting on the old connection then. It adds
   * nothing more, since its connection is closed.
   */
  private async expand(
    expansion: Expansion,
    connection: Connection,
    existing: Set<string> | null,
  ): Promise<void> {
    const signal = AbortSignal.any([this.lifetime.signal, connection.signal]);
    const sink = (file: FoundFile): void => {
      // Expansion may find one more file while the connection is closing.
      if (signal.aborted) return;
      if (existing?.has(fileKey(file.localPath, file.remotePath))) return;
      this.nextId += 1;
      const jobId = `${expansion.batchId}:${this.nextId}`;
      const record: JobRecord = {
        job: {
          jobId,
          batchId: expansion.batchId,
          connectionId: connection.id,
          server: expansion.server,
          direction: expansion.direction,
          localPath: file.localPath,
          remotePath: file.remotePath,
          bytesTotal: file.size,
          bytesDone: 0,
          rate: 0,
          state: 'queued',
          attempts: 0,
        },
        autoRetries: 0,
        enqueued: false,
      };
      if (file.error !== undefined) record.blocked = file.error;
      this.jobs.set(jobId, record);
      this.enqueue(record);
      this.touch(record);
      this.schedule();
    };
    const walk = expansion.direction === 'upload' ? expandUpload : expandDownload;
    try {
      await walk(connection, expansion.sources, expansion.targetDir, sink, signal);
    } catch (error) {
      console.error('Expanding a transfer request failed:', error);
    }
    // A rebind already started a new walk on another connection.
    if (expansion.connectionId !== connection.id) return;
    // Kept only when the connection closed mid-walk.
    if (this.lifetime.signal.aborted || !connection.signal.aborted) {
      this.expansions.delete(expansion);
    }
  }

  /** Walks an interrupted expansion again on another connection, skipping files that have a job. */
  private resumeExpansion(expansion: Expansion, to: string): void {
    const connection = this.deps.connection(to);
    if (!connection) return;
    const existing = new Set<string>();
    for (const record of this.jobs.values()) {
      if (record.job.batchId !== expansion.batchId) continue;
      existing.add(fileKey(record.job.localPath, record.job.remotePath));
    }
    expansion.connectionId = to;
    void this.expand(expansion, connection, existing);
  }

  control(action: QueueAction, jobIds?: readonly string[]): void {
    const records = jobIds
      ? jobIds.flatMap((id) => {
          const record = this.jobs.get(id);
          return record ? [record] : [];
        })
      : [...this.jobs.values()];
    for (const record of records) this.apply(action, record);
    this.schedule();
  }

  private apply(action: QueueAction, record: JobRecord): void {
    const state = record.job.state;
    switch (action) {
      case 'pause':
        if (state === 'running') this.stopRunning(record, { reason: 'pause' });
        else if (state === 'queued') this.settle(record, 'paused');
        return;
      case 'resume':
        if (state === 'paused') this.requeue(record);
        return;
      case 'retry':
        if (state === 'error' || state === 'cancelled') {
          record.autoRetries = 0;
          this.requeue(record);
        }
        return;
      case 'cancel':
        if (state === 'running') this.stopRunning(record, { reason: 'cancel' });
        else if (state === 'queued' || state === 'paused') this.settle(record, 'cancelled');
        return;
      case 'remove':
        if (state === 'done' || state === 'error' || state === 'cancelled') this.drop(record);
        return;
    }
  }

  /** Sends every job at once. */
  snapshot(): void {
    this.changed.clear();
    this.removed.clear();
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    this.lastFlush = Date.now();
    const jobs = [...this.jobs.values()].map((record) => this.view(record));
    this.deps.emit({ type: 'queue', jobs, removed: [], snapshot: true });
  }

  /**
   * Ends every job of a connection that is not finished: `cancelled` when
   * the user disconnected, `error` when the connection was lost. A lost
   * connection leaves paused jobs paused, so they stay paused if a rebind
   * moves them to a new connection.
   */
  endConnection(connectionId: string, state: 'error' | 'cancelled'): void {
    // A walk cut short by the user is not resumed.
    if (state === 'cancelled') {
      for (const expansion of this.expansions) {
        if (expansion.connectionId === connectionId) this.expansions.delete(expansion);
      }
    }
    for (const record of this.jobs.values()) {
      if (record.job.connectionId !== connectionId) continue;
      const current = record.job.state;
      if (current === 'running') {
        this.stopRunning(record, {
          reason: 'closed',
          message: state === 'error' ? CONNECTION_CLOSED : undefined,
        });
      } else if (current === 'queued' || (current === 'paused' && state === 'cancelled')) {
        this.settle(record, state, state === 'error' ? CONNECTION_CLOSED : undefined);
        if (state === 'error') record.lost = true;
      }
    }
  }

  /**
   * Moves the unfinished jobs of a connection that ended to another one:
   * queued and paused jobs, and jobs in error because the connection closed.
   * Jobs in error go back to the queue with a fresh set of automatic
   * retries, and resume where they stopped. A job still stopping moves once
   * it has stopped, so it never runs on both connections. Done, cancelled
   * and otherwise failed jobs stay. A walk of a queue:add request that the
   * closed connection cut short runs again on the new one, for the files
   * that have no job yet. Moving twice, or from an unknown connection,
   * changes nothing.
   */
  rebind(from: string, to: string): void {
    if (from === to) return;
    for (const expansion of this.expansions) {
      if (expansion.connectionId === from) this.resumeExpansion(expansion, to);
    }
    // The old connection's FIFO goes. Every job that waited in it moves or is no longer queued.
    this.waiting.delete(from);
    for (const record of this.jobs.values()) {
      if (record.job.connectionId !== from) continue;
      record.enqueued = false;
      if (record.job.state === 'running') record.moveTo = to;
      else this.move(record, to);
    }
    this.schedule();
  }

  private move(record: JobRecord, to: string): void {
    const state = record.job.state;
    if (state === 'done' || state === 'cancelled') return;
    if (state === 'error' && !record.lost) return;
    if (record.timer) clearTimeout(record.timer);
    record.timer = undefined;
    record.job.connectionId = to;
    record.autoRetries = 0;
    record.lost = undefined;
    if (state === 'paused') this.touch(record);
    else this.requeue(record);
  }

  /** Stops everything and sends nothing more. */
  shutdown(): void {
    this.lifetime.abort();
    for (const record of this.jobs.values()) {
      if (record.timer) clearTimeout(record.timer);
      record.timer = undefined;
      record.controller?.abort();
    }
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
  }

  private enqueue(record: JobRecord): void {
    if (record.enqueued) return;
    record.enqueued = true;
    const id = record.job.connectionId;
    let fifo = this.waiting.get(id);
    if (!fifo) {
      fifo = new Fifo();
      this.waiting.set(id, fifo);
    }
    fifo.push(record.job.jobId);
  }

  private requeue(record: JobRecord): void {
    record.lost = undefined;
    record.job.state = 'queued';
    record.job.error = undefined;
    record.job.rate = 0;
    this.enqueue(record);
    this.touch(record);
  }

  /** Moves a job that is not running to a resting state. */
  private settle(record: JobRecord, state: TransferJobState, error?: string): void {
    if (record.timer) clearTimeout(record.timer);
    record.timer = undefined;
    record.job.state = state;
    record.job.rate = 0;
    if (error !== undefined) record.job.error = error;
    this.touch(record);
  }

  private stopRunning(record: JobRecord, stop: NonNullable<JobRecord['stop']>): void {
    record.stop = stop;
    record.controller?.abort();
  }

  private drop(record: JobRecord): void {
    const id = record.job.jobId;
    this.jobs.delete(id);
    this.changed.delete(id);
    this.removed.add(id);
    this.scheduleFlush();
    // A removed download cannot be resumed any more, so its partial file goes too.
    if (record.job.direction === 'download' && record.job.state !== 'done' && record.source) {
      unlink(record.job.localPath + PART_SUFFIX).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          console.error('Removing a partial download failed:', error);
        }
      });
    }
  }

  private schedule(): void {
    if (this.lifetime.signal.aborted) return;
    for (const [connectionId, fifo] of this.waiting) {
      const connection = this.deps.connection(connectionId);
      const limit = connection ? connection.limit() : Number.POSITIVE_INFINITY;
      let count = this.running.get(connectionId) ?? 0;
      while (count < limit && fifo.size > 0) {
        const id = fifo.shift() as string;
        const record = this.jobs.get(id);
        if (!record) continue;
        record.enqueued = false;
        if (record.job.state !== 'queued' || record.timer) continue;
        count += 1;
        this.running.set(connectionId, count);
        void this.run(record, connection);
      }
      if (fifo.size === 0) this.waiting.delete(connectionId);
    }
  }

  private async run(record: JobRecord, connection: Connection | null): Promise<void> {
    const job = record.job;
    const controller = new AbortController();
    record.controller = controller;
    record.stop = undefined;
    record.samples = [];
    job.state = 'running';
    job.error = undefined;
    job.attempts += 1;
    this.touch(record);
    let fs: RemoteFs | null = null;
    let failure: unknown = null;
    try {
      if (record.blocked !== undefined) throw new PermanentError(record.blocked);
      if (!connection || connection.closed) throw new PermanentError(CONNECTION_CLOSED);
      fs = await acquireUnlessStopped(connection, controller.signal);
      const task = {
        localPath: job.localPath,
        remotePath: job.remotePath,
        source: record.source,
      };
      const progress = (done: number, total: number | null): void =>
        this.progress(record, done, total);
      try {
        await (job.direction === 'download' ? download : upload)(
          fs,
          task,
          controller.signal,
          progress,
        );
      } finally {
        record.source = task.source;
      }
    } catch (error) {
      failure = error;
    } finally {
      if (fs && connection) connection.release(fs);
      record.controller = undefined;
      record.samples = undefined;
      const count = (this.running.get(job.connectionId) ?? 1) - 1;
      if (count > 0) this.running.set(job.connectionId, count);
      else this.running.delete(job.connectionId);
    }
    if (this.lifetime.signal.aborted) return;
    this.finish(record, failure);
    const moveTo = record.moveTo;
    record.moveTo = undefined;
    if (moveTo !== undefined) this.move(record, moveTo);
    this.schedule();
  }

  private finish(record: JobRecord, failure: unknown): void {
    const job = record.job;
    job.rate = 0;
    const stop = record.stop;
    record.stop = undefined;
    if (stop) {
      if (stop.reason === 'pause') job.state = 'paused';
      else if (stop.reason === 'cancel') job.state = 'cancelled';
      else {
        job.state = stop.message ? 'error' : 'cancelled';
        if (stop.message) job.error = stop.message;
        record.lost = stop.message === CONNECTION_CLOSED;
      }
    } else if (failure === null) {
      job.state = 'done';
      if (job.bytesTotal !== null) job.bytesDone = job.bytesTotal;
    } else {
      const message = messageOf(failure);
      const permanent = failure instanceof PermanentError;
      job.error = message;
      if (!permanent && record.autoRetries < this.deps.retries()) {
        record.autoRetries += 1;
        job.state = 'queued';
        record.timer = setTimeout(() => {
          record.timer = undefined;
          if (record.job.state !== 'queued') return;
          this.enqueue(record);
          this.schedule();
        }, retryDelay(record.autoRetries));
      } else {
        job.state = 'error';
        // E.g. a retry the user started before reconnecting.
        record.lost = message === CONNECTION_CLOSED;
      }
    }
    this.touch(record);
  }

  private progress(record: JobRecord, done: number, total: number | null): void {
    record.job.bytesDone = done;
    record.job.bytesTotal = total;
    const samples = record.samples;
    if (samples) {
      const now = Date.now();
      const last = samples[samples.length - 1];
      if (!last || now - last[0] >= RATE_SAMPLE_MS) samples.push([now, done]);
      else last[1] = Math.max(last[1], done);
      while (samples.length > 2 && now - (samples[1]?.[0] ?? now) >= RATE_WINDOW_MS)
        samples.shift();
    }
    this.touch(record);
  }

  private rateOf(record: JobRecord): number {
    const samples = record.samples;
    if (!samples || samples.length < 2 || record.job.state !== 'running') return 0;
    const [firstTime, firstBytes] = samples[0] as [number, number];
    const [lastTime, lastBytes] = samples[samples.length - 1] as [number, number];
    const elapsed = lastTime - firstTime;
    return elapsed > 0 ? Math.max(0, ((lastBytes - firstBytes) * 1000) / elapsed) : 0;
  }

  private view(record: JobRecord): TransferJob {
    const job = { ...record.job, rate: this.rateOf(record) };
    if (job.error === undefined) delete job.error;
    return job;
  }

  private touch(record: JobRecord): void {
    this.changed.add(record.job.jobId);
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.flushTimer || this.lifetime.signal.aborted) return;
    const wait = Math.max(0, this.lastFlush + QUEUE_EVENT_INTERVAL_MS - Date.now());
    this.flushTimer = setTimeout(() => this.flush(), wait);
  }

  private flush(): void {
    this.flushTimer = null;
    this.lastFlush = Date.now();
    if (this.changed.size === 0 && this.removed.size === 0) return;
    const jobs: TransferJob[] = [];
    for (const id of this.changed) {
      const record = this.jobs.get(id);
      if (record) jobs.push(this.view(record));
    }
    const removed = [...this.removed];
    this.changed.clear();
    this.removed.clear();
    this.deps.emit({ type: 'queue', jobs, removed, snapshot: false });
  }
}
