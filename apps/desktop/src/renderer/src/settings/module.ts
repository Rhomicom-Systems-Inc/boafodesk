import {
  linksRecentEnabledSetting,
  recentFilesEnabledSetting,
  updatesEnabledSetting,
  type Command,
  type RendererModule,
} from '@boafodesk/contracts';
import { surfaceTransparencySetting, themeSetting, transparencySetting } from '@boafodesk/ui';
import { requestUpdateCheck } from '../UpdateNotice';
import { openSettingsCommand, settingsKind } from './settings-tab';
import { NAMESPACE, enTranslations } from './strings';

/** Checks for updates now. The update notice shows how it went. */
export const checkForUpdatesCommand: Command = {
  id: 'updater.check',
  titleKey: 'settings:checkForUpdates',
  run: () => requestUpdateCheck(),
};

/** The Settings tab, the settings it edits and the update check command. */
export const settingsModule: RendererModule = {
  id: 'settings',
  register(registry) {
    registry.registerTranslations(NAMESPACE, 'en', enTranslations);
    registry.registerSetting(themeSetting);
    registry.registerSetting(transparencySetting);
    registry.registerSetting(surfaceTransparencySetting);
    registry.registerSetting(updatesEnabledSetting);
    registry.registerSetting(recentFilesEnabledSetting);
    registry.registerSetting(linksRecentEnabledSetting);
    registry.registerTabKind(settingsKind);
    registry.registerCommand(openSettingsCommand);
    registry.registerCommand(checkForUpdatesCommand);
  },
};
