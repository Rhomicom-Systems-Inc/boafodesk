import type { RendererModule } from '@boafodesk/contracts';
import { fileTreeStrings, fileTreeView, refreshFilesCommand } from './file-tree';

export {
  BUFFER_SYNC_DELAY_MS,
  TextDocument,
  type DocumentCallbacks,
  type ExternalChange,
  type LoadedDocument,
  type SaveResult,
} from './document';
export { FILE_TREE_VIEW_ID } from './file-tree';

export const rendererModule: RendererModule = {
  id: 'files',
  register(registry) {
    registry.registerSidebarView(fileTreeView);
    registry.registerCommand(refreshFilesCommand);
    registry.registerTranslations('files', 'en', fileTreeStrings);
  },
};
