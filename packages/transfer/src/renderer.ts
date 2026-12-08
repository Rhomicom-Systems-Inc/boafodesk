import type { RendererModule } from '@boafodesk/contracts';
import { connectSshWithoutShell } from '@boafodesk/ssh/connect';
import { transferSettings } from './settings';
import { sftpView } from './sftp-view';
import { transferStrings } from './strings';
import { newTransferTabCommand } from './tab/commands';
import { watchRemoteEdits } from './tab/edit-status';
import { createTransferTabKind } from './tab/transfer-tab';

export const rendererModule: RendererModule = {
  id: 'transfer',
  register(registry) {
    registry.registerTranslations('transfer', 'en', transferStrings);
    for (const setting of transferSettings) registry.registerSetting(setting);
    registry.registerSidebarView(sftpView);
    registry.registerTabKind(createTransferTabKind({ connectSsh: connectSshWithoutShell }));
    registry.registerCommand(newTransferTabCommand);
  },
  activate(services) {
    return watchRemoteEdits(services);
  },
};
