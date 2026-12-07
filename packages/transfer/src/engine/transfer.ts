import { createReadStream } from 'node:fs';
import { mkdir, open, rename, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { posix } from 'node:path';
import type { RemoteFs } from '@kentedesk/contracts';
import { abortError } from './abort';
import { isSafeName } from './safe-name';

/** Suffix of a download in progress, next to its target. */
export const PART_SUFFIX = '.kdpart';

/** A failure that another attempt cannot fix, so it is not retried automatically. */
export class PermanentError extends Error {}

/**
 * How far an upload steps back from the remote size before it resumes. SFTP
 * keeps several writes in flight (up to 512 KB) and a server may complete
 * them out of order, so after a cut the file can end with a gap below its
 * size. Every gap lies within the writes that were in flight.
 */
export const UPLOAD_RESUME_MARGIN = 1024 * 1024;

/** Size and modification time of a job's source when its first attempt started. */
export interface SourceSnapshot {
  size: number;
  mtimeMs: number;
}

export interface TransferTask {
  localPath: string;
  remotePath: string;
  /** Set by the first attempt, read by later ones to decide whether to resume. */
  source?: SourceSnapshot;
}

export type Progress = (bytesDone: number, bytesTotal: number | null) => void;

function errnoCode(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | null)?.code;
}

/**
 * Downloads into "<target>.kdpart" and renames it over the target when
 * complete. A later attempt continues from the part file's size, unless the
 * remote file's size or time changed since the first attempt.
 */
export async function download(
  fs: RemoteFs,
  task: TransferTask,
  signal: AbortSignal,
  progress: Progress,
): Promise<void> {
  if (!isSafeName(posix.basename(task.remotePath))) {
    throw new PermanentError('The server sent an unusable file name');
  }
  const remote = await fs.stat(task.remotePath);
  if (!remote) throw new PermanentError('The remote file does not exist');
  if (remote.type === 'directory') throw new PermanentError('The remote path is a folder');
  const current = { size: remote.size, mtimeMs: remote.mtimeMs };
  const part = task.localPath + PART_SUFFIX;
  let offset = 0;
  if (task.source && task.source.size === current.size && task.source.mtimeMs === current.mtimeMs) {
    const partSize = await stat(part).then(
      (info) => info.size,
      () => 0,
    );
    if (partSize <= current.size) offset = partSize;
  }
  task.source = current;
  progress(offset, current.size);
  await mkdir(dirname(task.localPath), { recursive: true });
  const handle = await open(part, offset > 0 ? 'r+' : 'w');
  let position = offset;
  try {
    await handle.truncate(offset);
    for await (const chunk of fs.read(task.remotePath, offset, signal)) {
      await handle.write(chunk, 0, chunk.length, position);
      position += chunk.length;
      progress(position, current.size);
    }
  } finally {
    await handle.close();
  }
  if (signal.aborted) throw abortError(signal);
  if (position !== current.size) {
    throw new Error(`Received ${position} bytes, but the remote file has ${current.size}`);
  }
  await rename(part, task.localPath);
}

async function* readLocal(
  path: string,
  start: number,
  counter: (bytes: number) => void,
): AsyncIterable<Uint8Array> {
  for await (const chunk of createReadStream(path, { start, highWaterMark: 256 * 1024 })) {
    const bytes = chunk as Buffer;
    counter(bytes.length);
    yield bytes;
  }
}

/**
 * Uploads a local file. A later attempt continues from the remote file's
 * size, less UPLOAD_RESUME_MARGIN, if that size is smaller than the local
 * file and the local file's size and time are unchanged since the first
 * attempt. If the server reports a size
 * afterwards, it must match the local file.
 */
export async function upload(
  fs: RemoteFs,
  task: TransferTask,
  signal: AbortSignal,
  progress: Progress,
): Promise<void> {
  const local = await stat(task.localPath).catch((error: unknown) => {
    if (errnoCode(error) === 'ENOENT') throw new PermanentError('The local file does not exist');
    throw error;
  });
  if (!local.isFile()) throw new PermanentError('The local path is not a file');
  const current = { size: local.size, mtimeMs: local.mtimeMs };
  let offset = 0;
  if (task.source && task.source.size === current.size && task.source.mtimeMs === current.mtimeMs) {
    const remote = await fs.stat(task.remotePath);
    if (remote && remote.type === 'file' && remote.size < current.size) {
      offset = Math.max(0, remote.size - UPLOAD_RESUME_MARGIN);
    }
  }
  task.source = current;
  let sent = offset;
  progress(sent, current.size);
  await fs.write(
    task.remotePath,
    readLocal(task.localPath, offset, (bytes) => {
      sent += bytes;
      progress(sent, current.size);
    }),
    offset,
    signal,
  );
  if (signal.aborted) throw abortError(signal);
  const after = await fs.stat(task.remotePath);
  if (after && after.size !== current.size) {
    throw new Error(`The server has ${after.size} bytes, but the local file has ${current.size}`);
  }
}
