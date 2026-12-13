import type { WorkbenchServices } from './workbench';

/**
 * Workbench services that fail on every call. For tests and for code that
 * runs before the workbench exists. Override the members a test needs.
 */
export function unavailableWorkbenchServices(
  overrides: Partial<WorkbenchServices> = {},
): WorkbenchServices {
  const fail = (): never => {
    throw new Error('Workbench services are not available here');
  };
  return {
    openTab: fail,
    openFile: fail,
    openFileWith: fail,
    whenRestored: () => Promise.resolve(),
    activeTab: () => null,
    onActiveTabChange: () => () => undefined,
    listTabs: () => [],
    focusTab: fail,
    listCommands: () => [],
    runCommand: fail,
    showQuickPick: fail,
    showStatus: () => undefined,
    setStatusItem: () => undefined,
    showSidebarView: fail,
    translate: (key) => key,
    settings: { get: fail, set: fail, onChange: () => () => undefined },
    projects: { list: () => [], add: fail, remove: fail, onChange: () => () => undefined },
    ...overrides,
  };
}
