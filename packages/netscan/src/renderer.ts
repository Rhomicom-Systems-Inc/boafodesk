import type { RendererModule } from '@boafodesk/contracts';
import { netscanSettings } from './settings';

export const rendererModule: RendererModule = {
  id: 'netscan',
  register(registry) {
    for (const setting of netscanSettings) registry.registerSetting(setting);
  },
};
