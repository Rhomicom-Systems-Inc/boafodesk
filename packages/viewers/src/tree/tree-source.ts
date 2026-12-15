import {
  BYTES_READ_MAX,
  TREE_VIEW_MAX_BYTES,
  type BoafodeskApi,
  type BytesReadResult,
} from '@boafodesk/contracts';
import { chooseFormat } from './tree-format';
import type { TreeParseJobFactory } from './tree-client';
import type { TreeParseResult } from './tree-model';

export type TreeLoad =
  | { readonly status: 'ready'; readonly result: TreeParseResult; readonly size: number }
  | { readonly status: 'missing' }
  | { readonly status: 'not-file' }
  | { readonly status: 'too-large'; readonly size: number }
  | { readonly status: 'changed' };

/** How often a read starts again when the file changes under it, before the tab gives up. */
const READ_ATTEMPTS = 3;

async function readChunk(
  api: BoafodeskApi,
  path: string,
  offset: number,
): Promise<Extract<BytesReadResult, { ok: true }> | 'missing' | 'not-file'> {
  const result = await api.invoke('viewer:bytes:read', { path, offset, length: BYTES_READ_MAX });
  return result.ok ? result : result.reason;
}

interface Hooks {
  readonly api: BoafodeskApi;
  readonly path: string;
  readonly createJob: TreeParseJobFactory;
  /** Called between reads. A load that is no longer wanted stops there and ends its worker. */
  readonly cancelled: () => boolean;
}

/** One pass over the saved file. Null means the file changed while it was read. */
async function loadOnce(hooks: Hooks): Promise<TreeLoad | null> {
  const { api, path, createJob, cancelled } = hooks;
  const first = await readChunk(api, path, 0);
  if (first === 'missing' || first === 'not-file') return { status: first };
  if (first.size > TREE_VIEW_MAX_BYTES) return { status: 'too-large', size: first.size };
  const job = createJob(first.size);
  try {
    const choice = chooseFormat(path, first.data);
    let chunk = first;
    let offset = 0;
    for (;;) {
      // The job takes the bytes over, so the length is read before it does.
      const length = chunk.data.length;
      if (offset + length > first.size) return cancelJob(job);
      job.push(chunk.data);
      offset += length;
      if (offset >= first.size) break;
      if (length === 0 || cancelled()) return cancelJob(job);
      const next = await readChunk(api, path, offset);
      if (next === 'missing' || next === 'not-file') {
        job.cancel();
        return { status: next };
      }
      if (next.size !== first.size || next.mtimeMs !== first.mtimeMs) return cancelJob(job);
      chunk = next;
    }
    if (cancelled()) return cancelJob(job);
    const result = await job.parse(choice);
    return { status: 'ready', result, size: first.size };
  } catch (error) {
    job.cancel();
    throw error;
  }
}

function cancelJob(job: { cancel(): void }): null {
  job.cancel();
  return null;
}

/**
 * Reads the saved file in `viewer:bytes:read` slices, hands them to a parser
 * worker and resolves with its tree. Every slice must come from one version of
 * the file, so a change in size or modified time starts the read again.
 */
export async function loadTree(hooks: Hooks): Promise<TreeLoad> {
  for (let attempt = 0; attempt < READ_ATTEMPTS; attempt += 1) {
    const loaded = await loadOnce(hooks);
    if (loaded !== null) return loaded;
    if (hooks.cancelled()) break;
  }
  return { status: 'changed' };
}
