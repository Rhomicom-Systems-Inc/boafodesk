import type { RendererModule } from '@kentedesk/contracts';
import { createTerminalView } from '@kentedesk/terminal/view';
import { createSshCommands } from './renderer/commands';
import { profileTabKind } from './renderer/profile-editor';
import { sessionsView } from './renderer/sessions-view';
import { autoReconnectSetting } from './renderer/settings';
import { createSshTabKind } from './renderer/ssh-tab';
import { sshStrings } from './renderer/strings';

export { autoReconnectSetting } from './renderer/settings';
export { parseQuickConnect } from './renderer/quick-connect';

export const rendererModule: RendererModule = {
  id: 'ssh',
  register(registry) {
    registry.registerTranslations('ssh', 'en', sshStrings);
    registry.registerSetting(autoReconnectSetting);
    registry.registerTabKind(createSshTabKind(createTerminalView));
    registry.registerTabKind(profileTabKind);
    registry.registerSidebarView(sessionsView);
    for (const command of createSshCommands()) registry.registerCommand(command);
  },
};
