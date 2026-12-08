import type { RendererModule } from '@boafodesk/contracts';
import { speedSettings } from './settings';
import { speedStrings } from './strings';
import { createDashboardTabKind } from './tab/dashboard-tab';
import { boafodesk } from './tab/dom';
import { openDashboardAtStartup, openDashboardCommand } from './tab/startup';
import { createUPlot } from './tab/uplot-plot';

export const rendererModule: RendererModule = {
  id: 'speed',
  register(registry) {
    registry.registerTranslations('speed', 'en', speedStrings);
    for (const setting of speedSettings) registry.registerSetting(setting);
    registry.registerTabKind(createDashboardTabKind({ createPlot: createUPlot }));
    registry.registerCommand(openDashboardCommand);
  },
  activate(services) {
    void openDashboardAtStartup(services, boafodesk());
  },
};
