import {
  HTML_PREVIEW_KIND_ID,
  IMAGE_KIND_ID,
  PREVIEWABLE_EXTENSIONS,
  type WorkbenchServices,
} from '@boafodesk/contracts';
import { NAMESPACE } from './translations';

/** The tab kind that previews this file, or null when the file has no preview. */
export function previewKindFor(path: string): string | null {
  const name = path.split(/[\\/]/).pop() ?? path;
  const dot = name.lastIndexOf('.');
  const extension = dot <= 0 ? '' : name.slice(dot + 1).toLowerCase();
  if (!(PREVIEWABLE_EXTENSIONS as readonly string[]).includes(extension)) return null;
  return extension === 'svg' ? IMAGE_KIND_ID : HTML_PREVIEW_KIND_ID;
}

/**
 * Opens the preview of a saved file in a split to the right, or focuses the
 * one already open. It shows the file on disk, and reloads when the file is
 * saved. Failures go to the status bar.
 */
export async function openPreview(services: WorkbenchServices, path: string): Promise<void> {
  const kindId = previewKindFor(path);
  if (kindId === null) return;
  try {
    await services.openFile(path, { kindId, split: 'right' });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    services.showStatus(services.translate(`${NAMESPACE}:previewFailed`, { message }));
  }
}
