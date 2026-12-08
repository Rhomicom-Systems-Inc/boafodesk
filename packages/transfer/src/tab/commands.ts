import type { Command } from '@boafodesk/contracts';
import { TRANSFER_KIND_ID } from './transfer-tab';

export const newTransferTabCommand: Command = {
  id: 'transfer.newTab',
  titleKey: 'transfer:newTransferTab',
  keybinding: 'CmdOrCtrl+Alt+T',
  run(services) {
    services.openTab(TRANSFER_KIND_ID);
  },
};
