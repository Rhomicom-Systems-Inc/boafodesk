import type { RendererModule } from '@kentedesk/contracts';
import { terminalCommands } from './commands';
import { settingDefinitions } from './settings';
import { terminalKind } from './terminal-kind';
import { NAMESPACE, enTranslations } from './translations';

export { terminalKind, terminalStateSchema } from './terminal-kind';
export type { TerminalInstance, TerminalState } from './terminal-kind';

export const rendererModule: RendererModule = {
  id: 'terminal',
  register(registry) {
    registry.registerTranslations(NAMESPACE, 'en', enTranslations);
    for (const setting of settingDefinitions) registry.registerSetting(setting);
    registry.registerTabKind(terminalKind);
    for (const command of terminalCommands) registry.registerCommand(command);
  },
};
