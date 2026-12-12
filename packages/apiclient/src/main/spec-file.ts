import { open } from 'node:fs/promises';
import type { ApiError } from '@boafodesk/contracts';
import { messageOf } from './files';

/**
 * Reads a spec file the user picked, at most `maxBytes`. A larger file fails
 * with spec-too-large; an unreadable one with parse-error and the reason.
 */
export async function readSpecFile(
  path: string,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false; error: ApiError }> {
  const tooLarge: ApiError = { code: 'spec-too-large', what: 'document', limit: maxBytes };
  try {
    const handle = await open(path, 'r');
    try {
      const stats = await handle.stat();
      if (!stats.isFile()) {
        return { ok: false, error: { code: 'parse-error', message: 'Not a file.', line: null } };
      }
      if (stats.size > maxBytes) return { ok: false, error: tooLarge };
      const buffer = Buffer.alloc(Math.min(stats.size, maxBytes) + 1);
      let length = 0;
      for (;;) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
        if (bytesRead === 0) break;
        length += bytesRead;
        if (length > maxBytes) return { ok: false, error: tooLarge };
        if (length === buffer.length) break;
      }
      if (length > maxBytes) return { ok: false, error: tooLarge };
      return { ok: true, text: buffer.subarray(0, length).toString('utf8') };
    } finally {
      await handle.close();
    }
  } catch (error) {
    return {
      ok: false,
      error: {
        code: 'parse-error',
        message: `Cannot read the file: ${messageOf(error)}`.slice(0, 1024),
        line: null,
      },
    };
  }
}
