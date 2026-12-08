import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathFromLocalFileUrl, type PathAccess } from '@boafodesk/contracts';
import { extensionOf, IMAGE_CONTENT_TYPES } from './assets';

/** Larger images are refused rather than read into memory. */
export const MAX_LOCAL_IMAGE_BYTES = 64 * 1024 * 1024;

/** SVG can hold scripts. Served alone in a sandbox, it can only draw. */
export const SVG_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'";

function plain(status: number): Response {
  return new Response(null, {
    status,
    headers: { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' },
  });
}

/**
 * Answers a `kd-file://local/...` request: the image at that path, if it is
 * an image type the app knows and lies inside a path the user granted.
 * 403 when refused, 404 when missing.
 */
export async function serveLocalFile(url: string, access: PathAccess): Promise<Response> {
  const raw = pathFromLocalFileUrl(url);
  if (raw === null) return plain(404);
  const extension = extensionOf(raw);
  if (!Object.hasOwn(IMAGE_CONTENT_TYPES, extension)) return plain(403);
  const contentType = IMAGE_CONTENT_TYPES[extension] as string;
  // Checked before anything touches the disk: a Markdown file may point at a
  // network share, and opening one can leak the user's credentials.
  if (!access.isAllowed(raw)) return plain(403);
  const path = resolve(raw);

  let size: number;
  try {
    const info = await stat(path);
    if (!info.isFile()) return plain(404);
    size = info.size;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return plain(404);
    throw error;
  }
  if (size > MAX_LOCAL_IMAGE_BYTES) return plain(403);

  const body = await readFile(path);
  const headers: Record<string, string> = {
    'Content-Type': contentType,
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': 'no-cache',
  };
  if (contentType === 'image/svg+xml') headers['Content-Security-Policy'] = SVG_CSP;
  return new Response(new Uint8Array(body), { status: 200, headers });
}
