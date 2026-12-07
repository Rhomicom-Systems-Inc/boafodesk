import type { RendererModule } from '@kentedesk/contracts';
import { speedSettings } from './settings';

export const rendererModule: RendererModule = {
  id: 'speed',
  register(registry) {
    for (const setting of speedSettings) registry.registerSetting(setting);
  },
};
