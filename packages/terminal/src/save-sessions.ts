import type { RestoreStore } from './restore-store';
import { MAX_SAVED_LINES } from './restore-store';
import { lastLines } from './scrollback';
import type { SessionRecord } from './session-table';

/**
 * The folder to restore a session in: the last OSC 7 report if the shell sent
 * one, else the shell process's own folder, else where the shell started.
 */
export async function sessionCwd(
  record: SessionRecord,
  lookup: (pid: number) => Promise<string | null>,
): Promise<string> {
  const reported = record.osc7.cwd;
  if (reported) return reported;
  if (record.pid !== null) {
    const found = await lookup(record.pid);
    if (found) return found;
  }
  return record.startCwd;
}

export interface SaveResult {
  saved: number;
  failed: Error[];
}

/** Writes folder and scrollback of every session that has a restoreId. */
export async function saveSessions(
  records: readonly SessionRecord[],
  store: RestoreStore,
  lookup: (pid: number) => Promise<string | null>,
): Promise<SaveResult> {
  const result: SaveResult = { saved: 0, failed: [] };
  const outcomes = await Promise.allSettled(
    records.map(async (record) => {
      if (!record.restoreId) return false;
      const cwd = await sessionCwd(record, lookup);
      const scrollback = lastLines(record.scrollback.snapshot(), MAX_SAVED_LINES);
      return store.save(record.restoreId, { cwd, scrollback });
    }),
  );
  for (const outcome of outcomes) {
    if (outcome.status === 'fulfilled') {
      if (outcome.value) result.saved += 1;
    } else {
      result.failed.push(
        outcome.reason instanceof Error ? outcome.reason : new Error(String(outcome.reason)),
      );
    }
  }
  return result;
}
