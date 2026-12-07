import type { MainModule } from '@kentedesk/contracts';
import { registerExportMain } from './export/main';
import { remoteImagesSetting, themeSetting } from './settings';

export const mainModule: MainModule = {
  id: 'editor-md',
  register(registry) {
    // Main validates settings:set with these, so they must match the renderer's.
    registry.registerSetting(themeSetting);
    registry.registerSetting(remoteImagesSetting);
    registerExportMain(registry);
  },
};
