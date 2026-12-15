import { constants } from 'node:fs';
import { open, readFile, stat } from 'node:fs/promises';
import {
  MAX_OPEN_FILE_BYTES,
  type FileStat,
  type InvokeRequest,
  type InvokeResponse,
} from '@boafodesk/contracts';
import { writeFileAtomic } from './atomic-write';
import { BINARY_SNIFF_BYTES, decodeText, encodeText, looksBinary } from './text-codec';

/** mtimes cross IPC as doubles; allow for rounding, not for a real change. */
const MTIME_TOLERANCE_MS = 0.001;

/**
 * Reads at most the first BINARY_SNIFF_BYTES of a regular file, read-only,
 * and says whether the text decoder would refuse it as binary. Only call it
 * for a path that stat reported as a regular file, so a named pipe is never
 * opened.
 */
export async function sniffBinary(path: string): Promise<boolean> {
  // Non-blocking, so a path swapped for a named pipe after the stat cannot hang main.
  const handle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const head = new Uint8Array(BINARY_SNIFF_BYTES);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    return looksBinary(head.subarray(0, bytesRead));
  } finally {
    await handle.close();
  }
}

export async function statPath(path: string): Promise<FileStat | null> {
  try {
    const info = await stat(path);
    const isFile = info.isFile();
    return {
      size: info.size,
      mtimeMs: info.mtimeMs,
      isFile,
      isDirectory: info.isDirectory(),
      ...(isFile ? { looksBinary: info.size > 0 && (await sniffBinary(path)) } : {}),
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/**
 * Reads a text file. A file that looks binary is not read past its first
 * bytes and comes back as `{ reason: 'binary' }`, so a text tab can offer
 * the binary view.
 */
export async function readTextFile(path: string): Promise<InvokeResponse<'file:read'>> {
  const before = await stat(path);
  if (!before.isFile()) throw new Error('Not a file');
  if (before.size > 0 && (await sniffBinary(path))) {
    return { reason: 'binary', size: before.size, mtimeMs: before.mtimeMs };
  }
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
