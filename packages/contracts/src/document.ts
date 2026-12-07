import { z } from 'zod';

/** Line endings a file had when it was read. Text inside the app always uses LF. */
export const eolSchema = z.enum(['lf', 'crlf']);
export type Eol = z.infer<typeof eolSchema>;

/**
 * The part of a tab's state that describes a text document. Code and
 * Markdown tabs embed it in their own state. Unsaved text never goes in
 * here: it lives in main's buffer store under `bufferId`.
 */
export const documentStateSchema = z.object({
  bufferId: z.string().min(1).max(128),
  /** Absolute path, or null for an untitled document. */
  path: z.string().max(4096).nullable(),
  /** Encoding name as iconv-lite knows it, e.g. "utf-8", "utf-16le", "windows-1252". */
  encoding: z.string().min(1).max(64),
  /** True if the file started with a byte order mark. Written back the same way. */
  bom: z.boolean(),
  eol: eolSchema,
  /** File modification time when last read or written. Used to detect outside changes. */
  diskMtimeMs: z.number().nullable(),
});
export type DocumentState = z.infer<typeof documentStateSchema>;

export function newDocumentState(bufferId: string, path: string | null = null): DocumentState {
  return { bufferId, path, encoding: 'utf-8', bom: false, eol: 'lf', diskMtimeMs: null };
}

/** Files above this size open in the code editor even when they are Markdown. */
export const LARGE_FILE_BYTES = 5 * 1024 * 1024;

/** Largest file the app opens at all. */
export const MAX_OPEN_FILE_BYTES = 512 * 1024 * 1024;

/**
 * Scheme for local images shown in renderers, e.g. images in a Markdown
 * file. Main serves only image files inside paths the user granted.
 */
export const LOCAL_FILE_SCHEME = 'kd-file';

/** `kd-file://local/<path>` for an absolute path. Windows paths use forward slashes. */
export function localFileUrl(absolutePath: string): string {
  const slashed = absolutePath.replace(/\\/g, '/');
  const segments = slashed.split('/').map((segment) => encodeURIComponent(segment));
  const joined = segments.join('/');
  return `${LOCAL_FILE_SCHEME}://local${joined.startsWith('/') ? '' : '/'}${joined}`;
}

/**
 * The absolute path in a `kd-file://local/...` URL, or null if it is not one.
 * Windows drive paths come back as "C:/dir/file.png"; main normalizes them.
 */
export function pathFromLocalFileUrl(url: string): string | null {
  const prefix = `${LOCAL_FILE_SCHEME}://local/`;
  if (!url.startsWith(prefix)) return null;
  const rest = url.slice(prefix.length).split(/[?#]/, 1)[0] ?? '';
  let decoded: string;
  try {
    decoded = rest
      .split('/')
      .map((segment) => decodeURIComponent(segment))
      .join('/');
  } catch {
    return null;
  }
  return /^[A-Za-z]:\//.test(decoded) ? decoded : `/${decoded}`;
}
