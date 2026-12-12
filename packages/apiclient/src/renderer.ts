import type { RendererModule } from '@boafodesk/contracts';
import { apiclientStrings } from './strings';
import { createCommands } from './tab/commands';
import { createRequestTabKind } from './tab/request-tab';
import { createSpecTabKind } from './tab/spec-tab';

export const rendererModule: RendererModule = {
  id: 'apiclient',
  register(registry) {
    registry.registerTranslations('apiclient', 'en', apiclientStrings);
    registry.registerTabKind(createSpecTabKind());
    registry.registerTabKind(createRequestTabKind());
    for (const command of createCommands()) registry.registerCommand(command);
  },
};
