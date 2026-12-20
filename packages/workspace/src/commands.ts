import type { Command } from '@boafodesk/contracts';
import type { WorkbenchController } from './controller';
import { TABS_WRAP_KEY } from './tab-settings';

export const MARKDOWN_KIND_ID = 'markdown';
export const CODE_KIND_ID = 'code';

/** Workbench commands with their default keybindings. */
export function createWorkbenchCommands(controller: WorkbenchController): Command[] {
  const hasKind = (id: string) => () => controller.config.kinds.has(id);
  const active = () => controller.activeTab();
  return [
    {
      id: 'workspace.newMarkdown',
      titleKey: 'workspace:command.newMarkdown',
      keybinding: 'CmdOrCtrl+N',
      enabled: hasKind(MARKDOWN_KIND_ID),
      run: (services) => void services.openTab(MARKDOWN_KIND_ID),
    },
    {
      id: 'workspace.newCode',
      titleKey: 'workspace:command.newCode',
      enabled: hasKind(CODE_KIND_ID),
      run: (services) => void services.openTab(CODE_KIND_ID),
    },
    {
      id: 'workspace.openFile',
      titleKey: 'workspace:command.openFile',
      keybinding: 'CmdOrCtrl+O',
      run: () => controller.openFromDialog(),
    },
    {
      id: 'workspace.openRecent',
      titleKey: 'workspace:command.openRecent',
      run: () => controller.pickRecent(),
    },
    {
      id: 'workspace.connectTo',
      titleKey: 'workspace:command.connectTo',
      run: (services) => controller.connectTo(services),
    },
    {
      id: 'workspace.openWith',
      titleKey: 'workspace:command.openWith',
      enabled: () => {
        const tab = active();
        return tab !== null && controller.tabFilePath(tab.tabId) !== null;
      },
      async run() {
        const tab = active();
        const path = tab ? controller.tabFilePath(tab.tabId) : null;
        if (path !== null) await controller.openFileWith(path);
      },
    },
    {
      id: 'workspace.addProjectFolder',
      titleKey: 'workspace:command.addProjectFolder',
      async run(services) {
        await services.projects.add();
      },
    },
    {
      id: 'workspace.save',
      titleKey: 'workspace:command.save',
      keybinding: 'CmdOrCtrl+S',
      enabled: () => typeof active()?.instance?.save === 'function',
      async run() {
        await active()?.instance?.save?.();
      },
    },
    {
      id: 'workspace.saveAs',
      titleKey: 'workspace:command.saveAs',
      keybinding: 'CmdOrCtrl+Shift+S',
      enabled: () => typeof active()?.instance?.saveAs === 'function',
      async run() {
        await active()?.instance?.saveAs?.();
      },
    },
    {
      id: 'workspace.saveAll',
      titleKey: 'workspace:command.saveAll',
      run: () => controller.saveAll(),
    },
    {
      id: 'workspace.closeTab',
      titleKey: 'workspace:command.closeTab',
      keybinding: 'CmdOrCtrl+W',
      // Without a tab it closes the window, through the same prompts as the close button.
      async run() {
        const tab = active();
        if (tab) await controller.requestClose(tab.tabId);
        else await controller.confirmWindowClose();
      },
    },
    {
      id: 'workspace.renameTab',
      titleKey: 'workspace:command.renameTab',
      enabled: () => active() !== null,
      async run() {
        const tab = active();
        if (tab) await controller.promptRenameTab(tab.tabId);
      },
    },
    {
      id: 'workspace.keepTabOpen',
      titleKey: 'workspace:command.keepTabOpen',
      enabled: () => {
        const tab = active();
        return tab !== null && controller.isPreviewTab(tab.tabId);
      },
      run() {
        const tab = active();
        if (tab) controller.keepTabOpen(tab.tabId);
      },
    },
    {
      id: 'workspace.duplicateTab',
      titleKey: 'workspace:command.duplicateTab',
      enabled: () => {
        const tab = active();
        return tab !== null && controller.canDuplicate(tab.tabId);
      },
      async run() {
        const tab = active();
        if (tab) await controller.duplicateTab(tab.tabId);
      },
    },
    {
      id: 'workspace.toggleSidebar',
      titleKey: 'workspace:command.toggleSidebar',
      keybinding: 'CmdOrCtrl+B',
      run: () => controller.toggleSidebar(),
    },
    {
      id: 'workspace.splitRight',
      titleKey: 'workspace:command.splitRight',
      keybinding: 'CmdOrCtrl+\\',
      run: () => controller.split('right'),
    },
    {
      id: 'workspace.splitDown',
      titleKey: 'workspace:command.splitDown',
      run: () => controller.split('below'),
    },
    {
      id: 'workspace.focusNextGroup',
      titleKey: 'workspace:command.focusNextGroup',
      run: () => controller.focusGroup(1),
    },
    {
      id: 'workspace.focusPreviousGroup',
      titleKey: 'workspace:command.focusPreviousGroup',
      run: () => controller.focusGroup(-1),
    },
    {
      id: 'workspace.toggleDistractionFree',
      titleKey: 'workspace:command.toggleDistractionFree',
      keybinding: 'CmdOrCtrl+Alt+F',
      run: () => controller.setDistractionFree(!controller.getSnapshot().distractionFree),
    },
    {
      id: 'workspace.toggleTabWrap',
      titleKey: 'workspace:command.toggleTabWrap',
      async run() {
        await controller.settings.set(
          TABS_WRAP_KEY,
          !controller.settings.get<boolean>(TABS_WRAP_KEY),
        );
      },
    },
    {
      id: 'workspace.mergeWindows',
      titleKey: 'workspace:command.mergeWindows',
      run: () => controller.mergeWindows(),
    },
  ];
}
