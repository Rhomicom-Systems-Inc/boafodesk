import type { RendererModule } from '@boafodesk/contracts';
import { netscanSettings } from './settings';
import { netscanStrings } from './strings';
import { createNetToolsTabKind } from './tab/net-tools/net-tools-tab';
import { openNetToolsCommand } from './tab/net-tools/open-command';
import { openScannerCommand } from './tab/open-command';
import { createScannerTabKind } from './tab/scanner-tab';

export const rendererModule: RendererModule = {
  id: 'netscan',
  register(registry) {
    registry.registerTranslations('netscan', 'en', netscanStrings);
    for (const setting of netscanSettings) registry.registerSetting(setting);
    registry.registerTabKind(createScannerTabKind());
    registry.registerTabKind(createNetToolsTabKind());
    registry.registerCommand(openScannerCommand);
    registry.registerCommand(openNetToolsCommand);
  },
};
