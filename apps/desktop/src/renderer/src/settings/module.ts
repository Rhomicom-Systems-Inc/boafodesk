import type { RendererModule } from '@boafodesk/contracts';
import { themeSetting } from '@boafodesk/ui';
import { openSettingsCommand, settingsKind } from './settings-tab';
import { NAMESPACE, enTranslations } from './strings';

/** The Settings tab and the theme setting it edits. */
export const settingsModule: RendererModule = {
  id: 'settings',
  register(registry) {
    registry.registerTranslations(NAMESPACE, 'en', enTranslations);
    registry.registerSetting(themeSetting);
    registry.registerTabKind(settingsKind);
    registry.registerCommand(openSettingsCommand);
  },
};
