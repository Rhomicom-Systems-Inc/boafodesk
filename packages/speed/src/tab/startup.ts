import {
  DASHBOARD_TAB_KIND,
  type Command,
  type BoafodeskApi,
  type WorkbenchServices,
} from '@boafodesk/contracts';

/** Focuses this window's dashboard tab, or opens one. `first` puts a new tab at the front. */
export function openOrFocusDashboard(services: WorkbenchServices, first = false): void {
  const existing = services.listTabs().find((tab) => tab.kindId === DASHBOARD_TAB_KIND);
  if (existing) {
    services.focusTab(existing.tabId);
    return;
  }
  const tabId = services.openTab(DASHBOARD_TAB_KIND, undefined, first ? { first: true } : {});
  services.focusTab(tabId);
}

/**
 * Asks main once at startup whether to open the dashboard. Only the first
 * window to ask gets a yes. A dashboard restored with the window is left as
 * it is, so the tab that was active before the restart stays active. Errors
 * are logged, never thrown.
 */
export async function openDashboardAtStartup(
  services: WorkbenchServices,
  api: BoafodeskApi,
): Promise<void> {
  try {
    await services.whenRestored();
    const { openDashboard } = await api.invoke('speed:startup');
    if (!openDashboard) return;
    if (services.listTabs().some((tab) => tab.kindId === DASHBOARD_TAB_KIND)) return;
    openOrFocusDashboard(services, true);
  } catch (error) {
    console.error('Could not open the speed dashboard at startup', error);
  }
}

export const openDashboardCommand: Command = {
  id: 'speed.openDashboard',
  titleKey: 'speed:openDashboard',
  run(services) {
    openOrFocusDashboard(services);
  },
};
