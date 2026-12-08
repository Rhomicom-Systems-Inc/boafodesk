import { localFileUrl, pathFromLocalFileUrl } from '@boafodesk/contracts';

/** Where an image in a document comes from, and the URL to show it with. */
export type ImageSource =
  | { kind: 'local'; path: string; url: string }
  | { kind: 'remote'; url: string }
  | { kind: 'data'; url: string }
  | { kind: 'unavailable'; reason: 'empty' | 'untitled' | 'scheme' };

const WINDOWS_ABSOLUTE = /^[A-Za-z]:[\\/]/;

export function isAbsolutePath(path: string): boolean {
  return path.startsWith('/') || WINDOWS_ABSOLUTE.test(path) || path.startsWith('\\\\');
}

/** Folder of a path, with the separator style the path used. */
export function dirname(path: string): string {
  const cut = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
  if (cut < 0) return '';
  if (cut === 0) return path.slice(0, 1);
  if (cut === 2 && WINDOWS_ABSOLUTE.test(path)) return path.slice(0, 3);
  return path.slice(0, cut);
}

/** Joins `relative` to `folder` and resolves `.` and `..`. Uses forward slashes. */
export function resolvePath(folder: string, relative: string): string {
  const base = folder.replace(/\\/g, '/');
  // Backslashes separate folders only on Windows; elsewhere they can be part of a name.
  const windows = WINDOWS_ABSOLUTE.test(folder) || folder.startsWith('\\\\');
  const rel = windows ? relative.replace(/\\/g, '/') : relative;
  const joined = isAbsolutePath(rel) ? rel.replace(/\\/g, '/') : `${base}/${rel}`;
  const drive = /^[A-Za-z]:/.exec(joined)?.[0] ?? '';
  const unc = joined.startsWith('//');
  const parts: string[] = [];
  for (const part of joined.slice(drive.length).split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return `${unc ? '/' : drive}/${parts.join('/')}`;
}

function decode(value: string): string {
  try {
    return decodeURI(value);
  } catch {
    return value;
  }
}

/**
 * Works out how to show an image. Relative paths resolve against the
 * document's folder; untitled documents have none, so they show only
 * absolute, remote and data images.
 */
export function resolveImageSource(src: string, documentPath: string | null): ImageSource {
  const value = src.trim();
  if (value === '') return { kind: 'unavailable', reason: 'empty' };
  if (/^https?:\/\//i.test(value)) return { kind: 'remote', url: value };
  if (value.startsWith('//')) return { kind: 'remote', url: `https:${value}` };
  if (/^data:image\//i.test(value)) return { kind: 'data', url: value };
  const fromLocalUrl = pathFromLocalFileUrl(value);
  if (fromLocalUrl !== null)
    return { kind: 'local', path: fromLocalUrl, url: localFileUrl(fromLocalUrl) };
  if (/^file:\/\//i.test(value)) {
    let path: string;
    try {
      path = decodeURIComponent(new URL(value).pathname);
    } catch {
      return { kind: 'unavailable', reason: 'scheme' };
    }
    if (/^\/[A-Za-z]:\//.test(path)) path = path.slice(1);
    return { kind: 'local', path, url: localFileUrl(path) };
  }
  if (WINDOWS_ABSOLUTE.test(value) || value.startsWith('\\\\')) {
    const path = resolvePath('', decode(value));
    return { kind: 'local', path, url: localFileUrl(path) };
  }
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)) return { kind: 'unavailable', reason: 'scheme' };
  const pathPart = decode(value.split(/[?#]/, 1)[0] ?? '');
  if (pathPart.startsWith('/')) {
    const path = resolvePath('/', pathPart);
    return { kind: 'local', path, url: localFileUrl(path) };
  }
  if (documentPath === null) return { kind: 'unavailable', reason: 'untitled' };
  const path = resolvePath(dirname(documentPath), pathPart);
  return { kind: 'local', path, url: localFileUrl(path) };
}

function comparable(path: string): string {
  const slashed = path.replace(/\\/g, '/').replace(/\/+$/, '');
  return WINDOWS_ABSOLUTE.test(path) || path.startsWith('\\\\') ? slashed.toLowerCase() : slashed;
}

/** True if `path` is `folder` or inside it. */
export function isInside(path: string, folder: string): boolean {
  const target = comparable(path);
  const base = comparable(folder);
  if (base === '') return target.startsWith('/');
  return target === base || target.startsWith(`${base}/`);
}

/** True if the allowed list names the document or a folder that holds it. */
export function remoteImagesAllowed(
  allowed: readonly string[],
  documentPath: string | null,
): boolean {
  if (documentPath === null) return false;
  return allowed.some((entry) => isInside(documentPath, entry));
}

/** `target` relative to `folder` with forward slashes, for a Markdown link. Target must be inside folder. */
export function relativePath(folder: string, target: string): string {
  const base = folder.replace(/\\/g, '/').replace(/\/+$/, '');
  const full = target.replace(/\\/g, '/');
  return full.slice(base.length).replace(/^\/+/, '');
}

const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
};

/** A file name for pasted image bytes that have no name of their own. */
export function pastedImageName(mimeType: string, now: Date): string {
  const extension = EXTENSIONS[mimeType] ?? 'png';
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');
  return `image-${stamp}.${extension}`;
}

/** The image's alt text: its file name without the extension. */
export function altFromFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? name;
  return base.replace(/\.[^.]+$/, '');
}
