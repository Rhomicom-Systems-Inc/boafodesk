import { PDF_READ_CHUNK_MAX, type BoafodeskApi, type PdfReadResult } from '@boafodesk/contracts';

/** How much one `viewer:pdf:read` call asks for when reading a whole file. */
export const WHOLE_FILE_CHUNK = 8 * 1024 * 1024;

export type PdfReadFailure = 'missing' | 'too-large' | 'not-pdf' | 'changed';

/** Reading the file failed in a way the tab explains to the user. */
export class PdfReadError extends Error {
  constructor(readonly reason: PdfReadFailure) {
    super(`PDF read failed: ${reason}`);
    this.name = 'PdfReadError';
  }
}

export interface PdfSlice {
  readonly data: Uint8Array;
  readonly size: number;
  readonly mtimeMs: number;
}

/** One slice of the file. The slice is shorter than `length` only at the end of the file. */
export async function readSlice(
  api: BoafodeskApi,
  path: string,
  offset: number,
  length: number,
): Promise<PdfSlice> {
  const result: PdfReadResult = await api.invoke('viewer:pdf:read', {
    path,
    offset,
    length: Math.min(length, PDF_READ_CHUNK_MAX),
  });
  if (!result.ok) throw new PdfReadError(result.reason);
  return { data: result.data, size: result.size, mtimeMs: result.mtimeMs };
}

/**
 * Reads the whole file in chunks. Every chunk must come from the same version
 * of the file: if its size or modified time moves while reading, the pieces
 * would not fit together, so this throws and the tab starts again.
 */
export async function readWholeFile(
  api: BoafodeskApi,
  path: string,
): Promise<PdfSlice & { readonly data: Uint8Array }> {
  const first = await readSlice(api, path, 0, WHOLE_FILE_CHUNK);
  const data = new Uint8Array(first.size);
  if (first.data.length > data.length) throw new PdfReadError('changed');
  data.set(first.data, 0);
  let offset = first.data.length;
  while (offset < first.size) {
    const next = await readSlice(
      api,
      path,
      offset,
      Math.min(WHOLE_FILE_CHUNK, first.size - offset),
    );
    if (
      next.size !== first.size ||
      next.mtimeMs !== first.mtimeMs ||
      next.data.length === 0 ||
      offset + next.data.length > first.size
    ) {
      throw new PdfReadError('changed');
    }
    data.set(next.data, offset);
    offset += next.data.length;
  }
  return { data, size: first.size, mtimeMs: first.mtimeMs };
}
