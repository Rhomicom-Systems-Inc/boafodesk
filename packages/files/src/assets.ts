import { lstat, mkdir, open, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** Image types the app writes as assets and serves to renderers. */
export const IMAGE_CONTENT_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
};

export const MAX_ASSET_BYTES = 50 * 1024 * 1024;
const MAX_STEM_LENGTH = 80;
const MAX_UNIQUE_TRIES = 10000;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;

/** The lower-case extension of a file name, without the dot, or '' if none. */
export function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
}

/**
 * A safe file name for a pasted or dropped image: no folder parts, no
 * leading dot, only letters, digits, '-' and '_' in the stem, and an image
 * extension. Throws if the name has no image extension.
 */
export function sanitizeAssetName(fileName: string): string {
  const last = fileName.split(/[/\\]/).pop() ?? '';
  const extension = extensionOf(last);
  if (!Object.hasOwn(IMAGE_CONTENT_TYPES, extension)) {
    throw new Error('Only image files can be saved as assets');
  }
  let stem = last
    .slice(0, last.length - extension.length - 1)
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, MAX_STEM_LENGTH);
  if (stem === '') stem = 'image';
  if (WINDOWS_RESERVED.test(stem)) stem = `image-${stem}`;
  return `${stem}.${extension}`;
}

/** `name`, or `name-1`, `name-2` ... with the same extension. */
export function numberedName(name: string, n: number): string {
  if (n === 0) return name;
  const dot = name.lastIndexOf('.');
  return `${name.slice(0, dot)}-${n}${name.slice(dot)}`;
}

/**
 * Writes image bytes to `<folder of documentPath>/assets/` under a sanitized,
 * unused name. Returns the path relative to the document, with forward
 * slashes. Never overwrites a file: the name is claimed with an exclusive
 * create, so two pastes at once cannot collide.
 *
 * `documentPath` must be an existing file that `isAllowed` accepts. A granted
 * folder passed as the "document" is refused, so assets only ever go next to
 * a document the user chose. The assets folder itself may be outside the
 * grants, as it is for a file opened without its folder.
 */
export async function writeAsset(
  documentPath: string,
  fileName: string,
  data: Uint8Array,
  isAllowed: (path: string) => boolean,
): Promise<{ absolutePath: string; relativePath: string }> {
  if (data.byteLength > MAX_ASSET_BYTES) throw new Error('The image is too large');
  const name = sanitizeAssetName(fileName);
  const document = await stat(documentPath);
  if (!document.isFile()) throw new Error('Assets can only be added next to a file');
  if (!isAllowed(documentPath)) throw new Error('The document is outside the allowed files');
  const folder = join(dirname(documentPath), 'assets');
  await mkdir(folder, { recursive: true });
  // A symlinked assets folder could point anywhere; only a real folder is used.
  const info = await lstat(folder);
  if (!info.isDirectory()) throw new Error('The assets folder is not a plain folder');

  for (let n = 0; n < MAX_UNIQUE_TRIES; n++) {
    const candidate = numberedName(name, n);
    const absolutePath = join(folder, candidate);
    let handle;
    try {
      handle = await open(absolutePath, 'wx', 0o666);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw error;
    }
    try {
      await handle.writeFile(data);
      await handle.sync();
    } catch (error) {
      await handle.close();
      await rm(absolutePath, { force: true });
      throw error;
    }
    await handle.close();
    return { absolutePath, relativePath: `assets/${candidate}` };
  }
  throw new Error('Could not find a free file name in the assets folder');
}
