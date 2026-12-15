import { open } from 'node:fs/promises';
import type { BytesReadResult, InvokeRequest, PathAccess } from '@boafodesk/contracts';
import { canonicalPath } from '@boafodesk/files/main';

/** Temporary stand-in for the real handler of the binary stream. Drop on merge. */
export async function readBytesTemporarily(
  request: InvokeRequest<'viewer:bytes:read'>,
  access: PathAccess,
): Promise<BytesReadResult> {
  if (!access.isAllowed(request.path)) throw new Error('Access to this path was not granted');
  const real = canonicalPath(request.path);
  if (!access.isAllowed(real)) throw new Error('Access to this path was not granted');
  let handle;
  try {
    handle = await open(real, 'r');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return { ok: false, reason: 'missing' };
    throw error;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) return { ok: false, reason: 'not-file' };
    const length = Math.max(0, Math.min(request.length, info.size - request.offset));
    const data = new Uint8Array(length);
    let filled = 0;
    while (filled < length) {
      const { bytesRead } = await handle.read(
        data,
        filled,
        length - filled,
        request.offset + filled,
      );
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    return { ok: true, data: data.slice(0, filled), size: info.size, mtimeMs: info.mtimeMs };
  } finally {
    await handle.close();
  }
}
