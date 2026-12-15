import {
  TREE_EXTENSIONS,
  TREE_JSON_EXTENSIONS,
  TREE_KIND_ID,
  TREE_VIEW_MAX_BYTES,
  type WorkbenchServices,
} from '@boafodesk/contracts';
import { NAMESPACE } from './translations';

function extensionOf(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? path;
  const dot = name.lastIndexOf('.');
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
}

/** True when the tree view can show this file, by its extension. */
export function hasTreeView(path: string): boolean {
  return (TREE_EXTENSIONS as readonly string[]).includes(extensionOf(path));
}

/** True for the JSON files that Format document handles. */
export function isJsonFile(path: string): boolean {
  return (TREE_JSON_EXTENSIONS as readonly string[]).includes(extensionOf(path));
}

/**
 * Opens the tree of a saved file in a split to the right, or focuses the one
 * already open. A file over the tree's size limit gets a message instead. It shows the file on disk and reloads when the file is saved.
 * Failures go to the status bar.
 */
export async function openTree(
  services: WorkbenchServices,
  path: string,
  length = 0,
): Promise<void> {
  if (!hasTreeView(path)) return;
  // `length` counts characters, which is never more than the bytes on disk.
  if (length > TREE_VIEW_MAX_BYTES) {
    const limit = Math.round(TREE_VIEW_MAX_BYTES / (1024 * 1024));
    services.showStatus(services.translate(`${NAMESPACE}:treeTooLarge`, { limit }));
    return;
  }
  try {
    await services.openFile(path, { kindId: TREE_KIND_ID, split: 'right' });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    services.showStatus(services.translate(`${NAMESPACE}:treeFailed`, { message }));
  }
}
