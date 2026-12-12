import type { Command } from '@boafodesk/contracts';
import { VNC_KIND_ID } from './vnc-tab';

export const newVncTabCommand: Command = {
  id: 'vnc.newTab',
  titleKey: 'vnc:newConnection',
  run(services) {
    services.openTab(VNC_KIND_ID);
  },
};
