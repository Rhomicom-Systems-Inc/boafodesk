import { SCANNER_TAB_KIND, type Command, type WorkbenchServices } from '@boafodesk/contracts';

/** Focuses this window's scanner tab, or opens one. */
export function openOrFocusScanner(services: WorkbenchServices): void {
  const existing = services.listTabs().find((tab) => tab.kindId === SCANNER_TAB_KIND);
  if (existing) {
    services.focusTab(existing.tabId);
    return;
  }
  services.focusTab(services.openTab(SCANNER_TAB_KIND));
}

export const openScannerCommand: Command = {
  id: 'netscan.open',
  titleKey: 'netscan:openScanner',
  run(services) {
    openOrFocusScanner(services);
  },
};
