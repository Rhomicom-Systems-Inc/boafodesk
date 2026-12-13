import type { FileHandler } from '@boafodesk/contracts';

/** The last part of a path, with either separator. */
export function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

/**
 * The lower-case extension without the dot, or '' when there is none. A name
 * that only starts with a dot, such as ".gitignore", has no extension.
 */
export function extensionOf(path: string): string {
  const name = baseName(path);
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
}

/**
 * Picks the handler for a file: it must accept the extension and the size,
 * and match `kindId` when one is asked for. The highest priority wins; on a
 * tie the handler registered first wins.
 */
export function chooseFileHandler(
  handlers: readonly FileHandler[],
  path: string,
  size: number,
  kindId?: string,
): FileHandler | null {
  const extension = extensionOf(path);
  let best: FileHandler | null = null;
  for (const handler of handlers) {
    if (kindId !== undefined && handler.kindId !== kindId) continue;
    if (handler.extensions !== '*' && !handler.extensions.includes(extension)) continue;
    if (handler.maxBytes !== undefined && size > handler.maxBytes) continue;
    if (!best || handler.priority > best.priority) best = handler;
  }
  return best;
}

/**
 * Like chooseFileHandler, but when the handler that would win on extension
 * alone refuses the file by size and is final (finalWhenTooLarge), returns it
 * as too large instead of falling through to a lower handler.
 */
export function resolveFileHandler(
  handlers: readonly FileHandler[],
  path: string,
  size: number,
  kindId?: string,
): { readonly handler: FileHandler; readonly tooLarge: boolean } | null {
  const unlimited = chooseFileHandler(handlers, path, 0, kindId);
  if (
    unlimited?.finalWhenTooLarge &&
    unlimited.maxBytes !== undefined &&
    size > unlimited.maxBytes
  ) {
    return { handler: unlimited, tooLarge: true };
  }
  const handler = chooseFileHandler(handlers, path, size, kindId);
  return handler ? { handler, tooLarge: false } : null;
}

/**
 * Every handler that accepts the file, one per tab kind (its best), highest
 * priority first. For Open with.
 */
export function acceptingHandlers(
  handlers: readonly FileHandler[],
  path: string,
  size: number,
): FileHandler[] {
  const best = new Map<string, FileHandler>();
  for (const handler of handlers) {
    const chosen = chooseFileHandler([handler], path, size);
    if (!chosen) continue;
    const current = best.get(handler.kindId);
    if (!current || handler.priority > current.priority) best.set(handler.kindId, handler);
  }
  return [...best.values()].sort((a, b) => b.priority - a.priority);
}
