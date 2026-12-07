import type { WorkerRequest, WorkerResponse } from './worker-logic';

/** The part of worker_threads.Worker the runner uses. */
export interface WorkerLike {
  postMessage(message: WorkerRequest): void;
  on(event: 'message', listener: (message: WorkerResponse) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
  terminate(): Promise<unknown>;
}

export type RunResult =
  | { readonly ok: true; readonly response: WorkerResponse }
  | { readonly ok: false; readonly reason: 'timeout' | 'stopped' };

/** Longest a worker may spend on one file. */
export const DEFAULT_BUDGET_MS = 2000;

interface Pending {
  resolve(result: RunResult): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Runs matching requests one at a time on a worker thread. When a request
 * runs past its budget, or `stop()` is called, the thread is terminated and
 * the next request starts a fresh one.
 */
export class MatchRunner {
  private worker: WorkerLike | null = null;
  private pending: Pending | null = null;

  constructor(
    private readonly createWorker: () => WorkerLike,
    private readonly budgetMs: number = DEFAULT_BUDGET_MS,
  ) {}

  run(request: WorkerRequest): Promise<RunResult> {
    return new Promise((resolve, reject) => {
      const worker = this.worker ?? this.spawn();
      const timer = setTimeout(() => {
        this.kill();
        this.settle({ ok: false, reason: 'timeout' });
      }, this.budgetMs);
      this.pending = { resolve, reject, timer };
      worker.postMessage(request);
    });
  }

  /** Ends the running request, if any, and the worker thread. */
  stop(): void {
    this.kill();
    this.settle({ ok: false, reason: 'stopped' });
  }

  private spawn(): WorkerLike {
    const worker = this.createWorker();
    worker.on('message', (response) => {
      if (worker === this.worker) this.settle({ ok: true, response });
    });
    worker.on('error', (error) => {
      if (worker !== this.worker) return;
      this.kill();
      this.fail(error);
    });
    worker.on('exit', () => {
      if (worker !== this.worker) return;
      this.worker = null;
      this.fail(new Error('The search worker stopped unexpectedly'));
    });
    this.worker = worker;
    return worker;
  }

  private kill(): void {
    const worker = this.worker;
    this.worker = null;
    if (worker) {
      worker.terminate().catch(() => {
        // The thread is already gone, which is what we wanted.
      });
    }
  }

  private settle(result: RunResult): void {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    clearTimeout(pending.timer);
    pending.resolve(result);
  }

  private fail(error: Error): void {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    clearTimeout(pending.timer);
    pending.reject(error);
  }
}
