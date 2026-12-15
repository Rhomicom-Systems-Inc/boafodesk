import { BINARY_KIND_ID, type FileHandler, type RendererRegistry } from '@boafodesk/contracts';
import { binaryStateSchema } from './binary-state';
import { createBinaryTabKind } from './binary-tab';
import { binaryStrings } from './strings';

/**
 * Takes any file at the lowest rank and with no size limit, so it opens a
 * file every other handler is too small for (record 0033, row 10). The
 * workbench also opens it in place of a refusal.
 */
export const binaryFileHandler: FileHandler = {
  kindId: BINARY_KIND_ID,
  extensions: '*',
  priority: -100,
  createInit: (path) => ({ path }),
  pathOf: (state) => {
    const parsed = binaryStateSchema.safeParse(state);
    return parsed.success ? parsed.data.path : null;
  },
};

/** Registers the binary view's tab kind, its strings and its file handler. */
export function registerBinaryView(registry: RendererRegistry): void {
  registry.registerTranslations('viewers', 'en', binaryStrings);
  registry.registerTabKind(createBinaryTabKind());
  registry.registerFileHandler(binaryFileHandler);
}
