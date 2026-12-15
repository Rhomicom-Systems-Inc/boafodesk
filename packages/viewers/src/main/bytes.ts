import { constants, type Stats } from 'node:fs';
import { open, stat, type FileHandle } from 'node:fs/promises';
import type { BytesReadResult, InvokeRequest, PathAccess } from '@boafodesk/contracts';
import { canonicalPath } from '@boafodesk/files/main';

/**
 * Read-only, and never waiting on a named pipe that has no writer. Windows has
 * no O_NONBLOCK, and there the stat before the open already refused pipes.
 */
const READ_FLAGS = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0);

function requireAllowed(access: PathAccess, path: string): void {
  if (!access.isAllowed(path)) throw new Error('Access to this path was not granted');
}

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

export type OpenedFile =
  | { readonly ok: true; readonly handle: FileHandle; readonly info: Stats }
  | { readonly ok: false; readonly reason: 'missing' | 'not-file' };

/**
 * Opens a granted regular file for reading only. The grant is checked on the
 * path as given (before the disk is touched) and on where it really is, so a
 * link inside a granted folder cannot reach a file outside it. Directories,
 * device files, named pipes and sockets are `not-file`. The type is checked
 * before the open, so a pipe is never opened, and again on the open handle,
 * in case the path was swapped in between. The caller closes the handle.
 */
export async function openGrantedFile(path: string, access: PathAccess): Promise<OpenedFile> {
  requireAllowed(access, path);
  const real = canonicalPath(path);
  requireAllowed(access, real);
  try {
    const before = await stat(real);
    if (!before.isFile()) return { ok: false, reason: 'not-file' };
  } catch (error) {
    if (isMissing(error)) return { ok: false, reason: 'missing' };
    throw error;
  }
  let handle: FileHandle;
  try {
    handle = await open(real, READ_FLAGS);
  } catch (error) {
    if (isMissing(error)) return { ok: false, reason: 'missing' };
    if ((error as NodeJS.ErrnoException).code === 'EISDIR')
      return { ok: false, reason: 'not-file' };
    throw error;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) {
      await handle.close();
      return { ok: false, reason: 'not-file' };
    }
    return { ok: true, handle, info };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

/** Fills `target` from `position` until it is full or the file ends. Returns the bytes read. */
export async function readFully(
  handle: FileHandle,
  target: Uint8Array,
  position: number,
): Promise<number> {
  let filled = 0;
  while (filled < target.length) {
    const { bytesRead } = await handle.read(
      target,
      filled,
      target.length - filled,
      position + filled,
    );
    if (bytesRead === 0) break;
    filled += bytesRead;
  }
  return filled;
}

/**
 * `viewer:bytes:read`: at most BYTES_READ_MAX bytes (the schema's limit) from
 * an offset of any granted regular file. The file is opened, read and closed
 * for each call, so no handle outlives a request. An offset at or past the
 * end returns no bytes.
 */
export async function readBytes(
  request: InvokeRequest<'viewer:bytes:read'>,
  access: PathAccess,
): Promise<BytesReadResult> {
  const opened = await openGrantedFile(request.path, access);
  if (!opened.ok) return opened;
  const { handle, info } = opened;
  try {
    const length = Math.max(0, Math.min(request.length, info.size - request.offset));
    const data = new Uint8Array(length);
    const filled = length === 0 ? 0 : await readFully(handle, data, request.offset);
    return {
      ok: true,
      data: filled === length ? data : data.slice(0, filled),
      size: info.size,
      mtimeMs: info.mtimeMs,
    };
  } finally {
    await handle.close();
  }
}
