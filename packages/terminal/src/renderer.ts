import type { RendererModule } from '@kentedesk/contracts';
import { terminalKind } from './terminal-kind';

export { terminalKind, terminalStateSchema } from './terminal-kind';
export type { TerminalInstance, TerminalState } from './terminal-kind';

export const rendererModule: RendererModule = {
  id: 'terminal',
  register(registry) {
    registry.registerTabKind(terminalKind);
    registry.registerTranslations('terminal', 'en', {
      title: 'Terminal',
      exited: 'Process exited with code {{code}}',
      ended: 'Session ended',
      error: 'Terminal error: {{message}}',
    });
  },
};
