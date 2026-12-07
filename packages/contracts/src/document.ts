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
