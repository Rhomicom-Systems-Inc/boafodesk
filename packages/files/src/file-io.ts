import { readFile, stat } from 'node:fs/promises';
import {
  MAX_OPEN_FILE_BYTES,
  type FileStat,
  type InvokeRequest,
  type InvokeResponse,
} from '@boafodesk/contracts';
import { writeFileAtomic } from './atomic-write';
import { decodeText, encodeText } from './text-codec';

/** mtimes cross IPC as doubles; allow for rounding, not for a real change. */
const MTIME_TOLERANCE_MS = 0.001;

export async function statPath(path: string): Promise<FileStat | null> {
  try {
    const info = await stat(path);
    return {
      size: info.size,
      mtimeMs: info.mtimeMs,
      isFile: info.isFile(),
      isDirectory: info.isDirectory(),
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

export async function readTextFile(
  path: string,
): Promise<Exclude<InvokeResponse<'file:read'>, { reason: 'binary' }>> {
  const before = await stat(path);
  if (!before.isFile()) throw new Error('Not a file');
  if (before.size > MAX_OPEN_FILE_BYTES) throw new Error('The file is too large to open');
  const bytes = await readFile(path);
  const decoded = decodeText(bytes);
  return { ...decoded, mtimeMs: before.mtimeMs, size: bytes.length };
}

/**
 * Saves editor text. Refuses when the caller read the file at another mtime
 * than it has now, so a change made outside the app is not lost silently.
 */
export async function writeTextFile(
  request: InvokeRequest<'file:write'>,
): Promise<InvokeResponse<'file:write'>> {
  const current = await statPath(request.path);
  if (current !== null && !current.isFile) throw new Error('Not a file');
  if (request.expectedMtimeMs !== null && request.expectedMtimeMs !== undefined) {
    if (
      current === null ||
      Math.abs(current.mtimeMs - request.expectedMtimeMs) > MTIME_TOLERANCE_MS
    ) {
      return { ok: false, reason: 'changed-on-disk' };
    }
  }
  const bytes = encodeText(request.text, request.encoding, request.bom, request.eol);
  await writeFileAtomic(request.path, bytes);
  const after = await stat(request.path);
  return { ok: true, mtimeMs: after.mtimeMs, size: after.size };
}
