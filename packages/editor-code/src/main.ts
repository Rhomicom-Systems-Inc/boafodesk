import type { MainModule } from '@boafodesk/contracts';
import { settingDefinitions } from './settings';

export const mainModule: MainModule = {
  id: 'editor-code',
  register(registry) {
    // Main validates settings:set with these, so they must match the renderer's.
    for (const setting of settingDefinitions) registry.registerSetting(setting);
  },
};
