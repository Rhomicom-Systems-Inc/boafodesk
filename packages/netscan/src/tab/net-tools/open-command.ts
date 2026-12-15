import { NET_TOOLS_TAB_KIND, type Command, type WorkbenchServices } from '@boafodesk/contracts';
import type { NetToolsTabInit } from './state';

/** Opens a new network tools tab, which may start with a target filled in, and focuses it. */
export function openNetTools(services: WorkbenchServices, init?: NetToolsTabInit): void {
  services.focusTab(services.openTab(NET_TOOLS_TAB_KIND, init));
}

export const openNetToolsCommand: Command = {
  id: 'netscan.openNetTools',
  titleKey: 'netscan:openNetTools',
  run(services) {
    openNetTools(services);
  },
};
