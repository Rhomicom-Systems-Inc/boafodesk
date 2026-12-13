import { open } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
  HTML_PREVIEW_MAX_BYTES,
  IMAGE_VIEW_MAX_BYTES,
  PREVIEW_SCHEME,
  type PathAccess,
} from '@boafodesk/contracts';
import {
  canonicalPath,
  IMAGE_CONTENT_TYPES as IMAGE_TYPES,
  isCaseInsensitive,
  isInside,
} from '@boafodesk/files/main';
import type { PreviewEntry, PreviewTokenStore } from './preview-tokens';

/**
 * Privileges of the `kd-preview:` scheme, for the app's one
 * protocol.registerSchemesAsPrivileged call. `standard` gives each token its
 * own origin and lets relative links resolve. `secure` keeps the frame a
 * secure context. `corsEnabled` lets the page's fonts load: browsers fetch
 * fonts in CORS mode, and without it Chromium refuses every such request to
 * the scheme (the e2e test checks this). Responses send no
 * Access-Control-Allow-Origin header, since fonts load without one. Nothing
 * can read the bytes back: the preview runs no script, and the window's
 * policy has no `kd-preview:` in connect-src.
 */
export const PREVIEW_SCHEME_PRIVILEGES = {
  scheme: PREVIEW_SCHEME,
  privileges: { standard: true, secure: true, corsEnabled: true },
} as const;

const HTML_TYPES: Readonly<Record<string, string>> = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
};

const FONT_TYPES: Readonly<Record<string, string>> = {
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
};

/** Style sheets are text a page reads whole. Larger ones are refused. */
export const PREVIEW_STYLE_MAX_BYTES = 8 * 1024 * 1024;
export const PREVIEW_FONT_MAX_BYTES = 16 * 1024 * 1024;

interface ServedType {
  readonly contentType: string;
  readonly maxBytes: number;
}

/** What a folder-scope token may serve below the file's folder, by extension. */
export function servedType(extension: string): ServedType | null {
  if (Object.hasOwn(HTML_TYPES, extension)) {
    return { contentType: HTML_TYPES[extension]!, maxBytes: HTML_PREVIEW_MAX_BYTES };
  }
  if (extension === 'css') {
    return {
      contentType: 'text/css; charset=utf-8',
      maxBytes: PREVIEW_STYLE_MAX_BYTES,
    };
  }
  if (Object.hasOwn(IMAGE_TYPES, extension)) {
    return { contentType: IMAGE_TYPES[extension]!, maxBytes: IMAGE_VIEW_MAX_BYTES };
  }
  if (Object.hasOwn(FONT_TYPES, extension)) {
    return { contentType: FONT_TYPES[extension]!, maxBytes: PREVIEW_FONT_MAX_BYTES };
  }
  return null;
}

/** The lower-case extension of the last part of a path, or '' if none. */
export function extensionOf(path: string): string {
  const name = path.split(/[/\\]/).pop() ?? '';
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
}

export function isHtmlName(path: string): boolean {
  return Object.hasOwn(HTML_TYPES, extensionOf(path));
}

/**
 * The policy of every response for a token: nothing runs, and the page loads
 * images, styles and fonts only from its own token's origin (and inline
 * data), plus https when the user allowed remote content for the file.
 */
export function previewPolicy(token: string | null, allowRemote: boolean): string {
  if (token === null) return "sandbox; default-src 'none'";
  const origin = `${PREVIEW_SCHEME}://${token}`;
  const remote = allowRemote ? ' https:' : '';
  return [
    'sandbox',
    "default-src 'none'",
    `img-src ${origin} data:${remote}`,
    `style-src ${origin} 'unsafe-inline'${remote}`,
    `font-src ${origin} data:${remote}`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

function baseHeaders(entry: PreviewEntry | null): Record<string, string> {
  return {
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': previewPolicy(entry?.token ?? null, entry?.allowRemote ?? false),
  };
}

function refuse(status: number, entry: PreviewEntry | null): Response {
  return new Response(null, {
    status,
    headers: { ...baseHeaders(entry), 'Content-Type': 'text/plain; charset=utf-8' },
  });
}

/**
 * The relative path a request names below the token's folder, as parts, or
 * null when it must be refused. Separators and dot segments must be literal:
 * an encoded slash, backslash, NUL or colon, or any `.` or `..` part, is
 * refused rather than interpreted.
 */
export function requestParts(pathname: string): string[] | null {
  if (/%(2f|5c|00)/i.test(pathname) || pathname.includes('\\')) return null;
  const rawParts = pathname.split('/').slice(1);
  if (rawParts.length === 0) return null;
  const parts: string[] = [];
  for (const raw of rawParts) {
    let part: string;
    try {
      part = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (part === '' || part === '.' || part === '..') return null;
    if (/[\\/:\0]/.test(part)) return null;
    parts.push(part);
  }
  return parts;
}

/**
 * Reads one file for a response, through a handle so the size checked is the
 * size read. A folder or other special file counts as missing.
 */
async function readCapped(
  path: string,
  maxBytes: number,
): Promise<{ data: Uint8Array<ArrayBuffer> } | 'missing' | 'too-large'> {
  let handle;
  try {
    handle = await open(path, 'r');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR') return 'missing';
    throw error;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile()) return 'missing';
    if (info.size > maxBytes) return 'too-large';
    const data = new Uint8Array(info.size);
    let filled = 0;
    while (filled < data.byteLength) {
      const { bytesRead } = await handle.read(data, filled, data.byteLength - filled, filled);
      if (bytesRead === 0) break;
      filled += bytesRead;
    }
    return { data: filled === data.byteLength ? data : data.slice(0, filled) };
  } finally {
    await handle.close();
  }
}

/**
 * Answers a `kd-preview://<token>/<path>` request. The HTML file itself is
 * served for any live token. A folder-scope token also serves HTML, CSS,
 * image and font files below the file's folder. Every path is checked on its
 * text first and then on where it really is, against the token's folder and
 * the user's grants, so neither `..` nor a symlink can reach outside.
 */
export async function servePreview(
  request: { readonly url: string; readonly method: string },
  store: PreviewTokenStore,
  access: PathAccess | null,
): Promise<Response> {
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return refuse(400, null);
  }
  if (url.protocol !== `${PREVIEW_SCHEME}:`) return refuse(404, null);
  const entry = store.get(url.host) ?? null;
  if (entry === null) return refuse(404, null);
  if (request.method !== 'GET') return refuse(405, entry);
  if (access === null) return refuse(503, entry);

  const parts = requestParts(url.pathname);
  if (parts === null) return refuse(403, entry);

  const insensitive = isCaseInsensitive();
  let target: string;
  let type: ServedType | null;
  if (parts.length === 1 && parts[0] === entry.name) {
    // The HTML file itself, checked again: the user may have removed the
    // grant, or the path may now be a link to somewhere else.
    if (!access.isAllowed(entry.path)) return refuse(403, entry);
    target = canonicalPath(entry.path);
    const same = insensitive
      ? target.toLowerCase() === entry.file.toLowerCase()
      : target === entry.file;
    if (!same) return refuse(403, entry);
    type = servedType(extensionOf(entry.file));
  } else {
    if (entry.folder === null) return refuse(403, entry);
    const lexical = join(entry.folder, ...parts);
    if (!isInside(lexical, entry.folder, insensitive)) return refuse(403, entry);
    type = servedType(extensionOf(lexical));
    if (type === null) return refuse(403, entry);
    // Checked on the text before anything touches the disk.
    if (!access.isAllowed(lexical)) return refuse(403, entry);
    target = canonicalPath(lexical);
    // A symlink inside the folder may point anywhere, and at any type.
    if (!isInside(target, entry.folder, insensitive)) return refuse(403, entry);
    if (servedType(extensionOf(target))?.contentType !== type.contentType) {
      return refuse(403, entry);
    }
  }
  if (type === null || !access.isAllowed(target)) return refuse(403, entry);

  const read = await readCapped(resolve(target), type.maxBytes);
  if (read === 'missing') return refuse(404, entry);
  if (read === 'too-large') return refuse(403, entry);
  return new Response(read.data, {
    status: 200,
    headers: { ...baseHeaders(entry), 'Content-Type': type.contentType },
  });
}
