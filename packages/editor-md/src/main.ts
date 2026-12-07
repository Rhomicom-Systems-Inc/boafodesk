import type { MainModule } from '@kentedesk/contracts';
import { remoteImagesSetting, themeSetting } from './settings';

export const mainModule: MainModule = {
  id: 'editor-md',
  register(registry) {
    // Main validates settings:set with these, so they must match the renderer's.
    registry.registerSetting(themeSetting);
    registry.registerSetting(remoteImagesSetting);
  },
};
