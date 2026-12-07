import { readFile, stat } from 'node:fs/promises';
import { extname, resolve } from 'node:path';

/** Largest image that is embedded. Bigger files are left as they are. */
export const MAX_INLINE_IMAGE_BYTES = 20 * 1024 * 1024;

const MIME_TYPES: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
};

export interface ImageFiles {
  size(path: string): Promise<number | null>;
  read(path: string): Promise<Buffer>;
}

export interface InlineImagesOptions {
  /** Folder of the document, used for relative paths. null when the document has no file. */
  folder: string | null;
  /** PathAccess.isAllowed: a file outside granted paths is never read. */
  isAllowed(path: string): boolean;
  files?: ImageFiles;
}

const nodeFiles: ImageFiles = {
  async size(path) {
    try {
      const info = await stat(path);
      return info.isFile() ? info.size : null;
    } catch {
      return null;
    }
  },
  read: (path) => readFile(path),
};

/** An img tag, with quoted attribute values kept whole so a ">" inside one does not end the tag. */
const IMG_TAG = /<img\b(?:"[^"]*"|'[^']*'|[^>"'])*>/gi;
const SRC_ATTRIBUTE = /(\bsrc\s*=\s*)(?:"([^"]*)"|'([^']*)')/i;

function decodeAttribute(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

export function isLocalReference(src: string): boolean {
  return src !== '' && !/^(?:data|https?|file|blob):/i.test(src) && !src.startsWith('//');
}

function toPath(src: string): string | null {
  const withoutFragment = src.split(/[?#]/, 1)[0] ?? '';
  try {
    return decodeURIComponent(withoutFragment);
  } catch {
    return null;
  }
}

/** A data: URL for an allowed local image reference, or null when it must not be read. */
export async function localImageDataUrl(
  src: string,
  options: InlineImagesOptions,
  files: ImageFiles = options.files ?? nodeFiles,
): Promise<string | null> {
  const reference = toPath(src);
  if (reference === null || reference === '') return null;
  const mime = MIME_TYPES[extname(reference).toLowerCase()];
  if (!mime) return null;
  const isAbsolute = /^(?:[A-Za-z]:[\\/]|[\\/])/.test(reference);
  if (!isAbsolute && options.folder === null) return null;
  const resolved = resolve(options.folder ?? '', reference);
  if (!options.isAllowed(resolved)) return null;
  try {
    const size = await files.size(resolved);
    if (size === null || size > MAX_INLINE_IMAGE_BYTES) return null;
    const data = await files.read(resolved);
    return `data:${mime};base64,${data.toString('base64')}`;
  } catch {
    return null;
  }
}

/**
 * Replaces the src of local images with data: URLs so the exported file
 * stands alone. Images that are remote, missing, too big, of another type or
 * outside the folders the app may read stay as written.
 */
export async function inlineLocalImages(
  html: string,
  options: InlineImagesOptions,
): Promise<string> {
  const files = options.files ?? nodeFiles;
  const tags = [...html.matchAll(IMG_TAG)];
  const replacements = await Promise.all(
    tags.map(async (match) => {
      const tag = match[0];
      const src = SRC_ATTRIBUTE.exec(tag);
      if (!src) return tag;
      const value = src[2] ?? src[3] ?? '';
      if (!isLocalReference(decodeAttribute(value).trim())) return tag;
      const dataUrl = await localImageDataUrl(decodeAttribute(value).trim(), options, files);
      if (dataUrl === null) return tag;
      return tag.replace(SRC_ATTRIBUTE, (_all, prefix: string) => `${prefix}"${dataUrl}"`);
    }),
  );
  let index = 0;
  return html.replace(IMG_TAG, () => replacements[index++] ?? '');
}
