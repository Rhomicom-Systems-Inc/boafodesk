import type { RendererModule, TabKind } from '@boafodesk/contracts';
import {
  createTerminalView,
  setTerminalMenuText,
  setTerminalViewSettings,
  setTerminalViewText,
  terminalContextMenu,
} from '@boafodesk/terminal/view';
import { createSshCommands } from './renderer/commands';
import { profileTabKind } from './renderer/profile-editor';
import { sessionsView } from './renderer/sessions-view';
import { autoReconnectSetting } from './renderer/settings';
import { createSshTabKind } from './renderer/ssh-tab';
import type { SshTabState } from './renderer/tab-state';
import { sshStrings } from './renderer/strings';

export { autoReconnectSetting } from './renderer/settings';
export { parseQuickConnect } from './renderer/quick-connect';

/**
 * The SSH tab uses the terminal's view, which reads its font settings and the
 * paste confirm and menu text from module state. Set them before every render, as the
 * terminal tab does, so an SSH tab opened first still gets them.
 */
function withTerminalViewSettings(kind: TabKind<SshTabState>): TabKind<SshTabState> {
  return {
    ...kind,
    render(host, state, context) {
      const { settings, translate } = context.services;
      setTerminalViewSettings(settings);
      setTerminalViewText({
        title: (lineCount) => translate('terminal:pasteTitle', { count: lineCount }),
        description: translate('terminal:pasteDescription'),
        paste: translate('terminal:pasteConfirm'),
        cancel: translate('terminal:pasteCancel'),
      });
      setTerminalMenuText({
        copy: translate('terminal:menuCopy'),
        paste: translate('terminal:menuPaste'),
        selectAll: translate('terminal:menuSelectAll'),
        clear: translate('terminal:menuClear'),
      });
      return kind.render(host, state, context);
    },
  };
}

export const rendererModule: RendererModule = {
  id: 'ssh',
  register(registry) {
    registry.registerTranslations('ssh', 'en', sshStrings);
    registry.registerSetting(autoReconnectSetting);
    registry.registerTabKind(
      withTerminalViewSettings(createSshTabKind(createTerminalView, terminalContextMenu)),
    );
    registry.registerTabKind(profileTabKind);
    registry.registerSidebarView(sessionsView);
    for (const command of createSshCommands()) registry.registerCommand(command);
  },
};
