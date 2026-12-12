import type { RendererModule } from '@boafodesk/contracts';
import { connectSshWithoutShell } from '@boafodesk/ssh/connect';
import { vncStrings } from './strings';
import { newVncTabCommand } from './tab/commands';
import { createVncTabKind } from './tab/vnc-tab';

export const rendererModule: RendererModule = {
  id: 'vnc',
  register(registry) {
    registry.registerTranslations('vnc', 'en', vncStrings);
    registry.registerTabKind(createVncTabKind({ connectSsh: connectSshWithoutShell }));
    registry.registerCommand(newVncTabCommand);
  },
};
