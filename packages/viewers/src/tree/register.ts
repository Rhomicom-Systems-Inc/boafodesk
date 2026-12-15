import {
  TREE_JSON_EXTENSIONS,
  TREE_KIND_ID,
  TREE_VIEW_MAX_BYTES,
  TREE_XML_EXTENSIONS,
  type FileHandler,
  type RendererRegistry,
} from '@boafodesk/contracts';
import { treeStrings } from './strings';
import { createTreeTabKind } from './tree-tab';
import { treeStateSchema } from './tree-state';

/**
 * Below the code editor's 0, so XML and JSON open in the editor and the tree is
 * a choice. Also below the HTML preview and the SVG picture (-10), which take
 * a file the editor cannot, so an SVG still opens in the editor by default.
 */
export const TREE_PRIORITY = -20;

function handler(extensions: readonly string[]): FileHandler {
  return {
    kindId: TREE_KIND_ID,
    extensions,
    priority: TREE_PRIORITY,
    maxBytes: TREE_VIEW_MAX_BYTES,
    // No finalWhenTooLarge: a file over the limit falls through to the code editor.
    createInit: (path) => ({ path }),
    pathOf: (state) => {
      const parsed = treeStateSchema.safeParse(state);
      return parsed.success ? parsed.data.path : null;
    },
  };
}

/** The tree tab kind, its strings and the XML and JSON files it opens. */
export function registerTreeView(registry: RendererRegistry): void {
  registry.registerTranslations('viewers', 'en', treeStrings);
  registry.registerTabKind(createTreeTabKind());
  registry.registerFileHandler(handler(TREE_XML_EXTENSIONS));
  registry.registerFileHandler(handler(TREE_JSON_EXTENSIONS));
}
