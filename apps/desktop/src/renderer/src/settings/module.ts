import type { RendererModule } from '@boafodesk/contracts';
import { themeSetting, transparencySetting } from '@boafodesk/ui';
import { openSettingsCommand, settingsKind } from './settings-tab';
import { NAMESPACE, enTranslations } from './strings';

/** The Settings tab and the appearance settings it edits. */
export const settingsModule: RendererModule = {
  id: 'settings',
  register(registry) {
    registry.registerTranslations(NAMESPACE, 'en', enTranslations);
    registry.registerSetting(themeSetting);
    registry.registerSetting(transparencySetting);
    registry.registerTabKind(settingsKind);
    registry.registerCommand(openSettingsCommand);
  },
};
