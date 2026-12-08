import type { TransferJob } from '@boafodesk/contracts';

export interface QueueChange {
  readonly jobs: TransferJob[];
  readonly removed: string[];
}

const FINISHED = new Set<TransferJob['state']>(['done', 'error', 'cancelled']);

/**
 * Main's copy of the engine's queue, so a new tab can list it at once. Jobs
 * that were in the queue when the engine crashed stay as failed "orphans"
 * until the user removes them: the engine no longer knows them.
 */
export class QueueMirror {
  private readonly jobs = new Map<string, TransferJob>();
  private readonly orphans = new Set<string>();

  list(): TransferJob[] {
    return [...this.jobs.values()];
  }

  /** Applies a queue event and returns what windows must hear. */
  apply(event: { jobs: TransferJob[]; removed: string[]; snapshot: boolean }): QueueChange {
    const removed = new Set(event.removed);
    if (event.snapshot) {
      const present = new Set(event.jobs.map((job) => job.jobId));
      for (const id of this.jobs.keys()) {
        if (!present.has(id) && !this.orphans.has(id)) removed.add(id);
      }
    }
    for (const id of removed) {
      this.jobs.delete(id);
      this.orphans.delete(id);
    }
    for (const job of event.jobs) {
      this.jobs.set(job.jobId, job);
      this.orphans.delete(job.jobId);
    }
    return { jobs: event.jobs, removed: [...removed] };
  }

  /** The engine is gone: every unfinished job failed. */
  crashed(message: string): QueueChange {
    const changed: TransferJob[] = [];
    for (const job of this.jobs.values()) {
      this.orphans.add(job.jobId);
      if (FINISHED.has(job.state)) continue;
      const failed: TransferJob = { ...job, state: 'error', error: message, rate: 0 };
      this.jobs.set(job.jobId, failed);
      changed.push(failed);
    }
    return { jobs: changed, removed: [] };
  }

  /** Drops orphans for a "remove" action, all of them or those listed. */
  removeOrphans(jobIds?: readonly string[]): string[] {
    const wanted = jobIds ? new Set(jobIds) : null;
    const removed: string[] = [];
    for (const id of this.orphans) {
      if (wanted && !wanted.has(id)) continue;
      this.orphans.delete(id);
      this.jobs.delete(id);
      removed.push(id);
    }
    return removed;
  }
}
