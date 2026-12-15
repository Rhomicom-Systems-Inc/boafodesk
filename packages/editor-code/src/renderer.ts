import { MAX_OPEN_FILE_BYTES, type RendererModule } from '@boafodesk/contracts';
import {
  formatDocumentCommand,
  goToLineCommand,
  openPreviewCommand,
  openTreeCommand,
  toggleWordWrapCommand,
} from './commands';
import { CODE_KIND_ID, codeKind } from './kind';
import { settingDefinitions } from './settings';
import { codeStateSchema } from './state';
import { NAMESPACE, enTranslations } from './translations';

export { codeKind } from './kind';
export { codeStateSchema, type CodeState } from './state';

export const rendererModule: RendererModule = {
  id: 'editor-code',
  register(registry) {
    registry.registerTranslations(NAMESPACE, 'en', enTranslations);
    for (const setting of settingDefinitions) registry.registerSetting(setting);
    registry.registerTabKind(codeKind);
    registry.registerCommand(goToLineCommand);
    registry.registerCommand(toggleWordWrapCommand);
    registry.registerCommand(openPreviewCommand);
    registry.registerCommand(openTreeCommand);
    registry.registerCommand(formatDocumentCommand);
    registry.registerFileHandler({
      kindId: CODE_KIND_ID,
      extensions: '*',
      priority: 0,
      maxBytes: MAX_OPEN_FILE_BYTES,
      // A file that looks binary opens in the binary view instead (M5.16).
      readsText: true,
      createInit: (path, location) => ({ path, ...(location ? { location } : {}) }),
      pathOf: (state) => {
        const parsed = codeStateSchema.safeParse(state);
        return parsed.success ? parsed.data.path : null;
      },
    });
  },
};
