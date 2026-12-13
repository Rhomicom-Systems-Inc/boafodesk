import { open, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  PDF_ASSET_NAME,
  PDF_VIEW_MAX_BYTES,
  type InvokeRequest,
  type PathAccess,
  type PdfReadResult,
} from '@boafodesk/contracts';
import { canonicalPath } from '@boafodesk/files/main';
import { extensionOf } from './preview-scheme';

function requireAllowed(access: PathAccess, path: string): void {
  if (!access.isAllowed(path)) throw new Error('Access to this path was not granted');
}

/**
 * One slice of a granted `.pdf` file. The grant is checked on the path as
 * given (before the disk is touched) and on where it really is, so a `.pdf`
 * link inside a granted folder cannot reach a file outside it. Both names
 * must end in `.pdf`.
 */
export async function readPdfSlice(
  request: InvokeRequest<'viewer:pdf:read'>,
  access: PathAccess,
): Promise<PdfReadResult> {
  requireAllowed(access, request.path);
  if (extensionOf(request.path) !== 'pdf') return { ok: false, reason: 'not-pdf' };
  const real = canonicalPath(request.path);
  requireAllowed(access, real);
  if (extensionOf(real) !== 'pdf') return { ok: false, reason: 'not-pdf' };

  let handle;
  try {
    handle = await open(real, 'r');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR') {
      return { ok: false, reason: 'missing' };
    }
    throw error;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) return { ok: false, reason: 'missing' };
    if (info.size > PDF_VIEW_MAX_BYTES) return { ok: false, reason: 'too-large' };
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

/** The folder of each kind, as the build copies them from pdfjs-dist. */
export const PDF_ASSET_FOLDERS = {
  cmap: 'cmaps',
  font: 'standard_fonts',
  wasm: 'wasm',
} as const satisfies Record<InvokeRequest<'viewer:pdf:asset'>['kind'], string>;

/**
 * A pdf.js data file from `root` (the build's copy of the three folders), by
 * name only. The name is checked again here, so no path ever reaches the
 * disk. Null when there is no such file.
 */
export async function readPdfAsset(
  root: string,
  request: InvokeRequest<'viewer:pdf:asset'>,
): Promise<{ data: Uint8Array<ArrayBuffer> } | null> {
  if (!PDF_ASSET_NAME.test(request.name) || request.name.includes('..')) return null;
  const folder = PDF_ASSET_FOLDERS[request.kind];
  try {
    const data = await readFile(join(root, folder, request.name));
    return { data: new Uint8Array(data) };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR') return null;
    throw error;
  }
}
