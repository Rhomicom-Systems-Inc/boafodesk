import type { RendererModule } from '@boafodesk/contracts';
import { tabSettingDefinitions } from './tab-settings';
import { textKind } from './text-kind';

export { Workbench, type WorkbenchProps } from './Workbench';
export type { Translate } from './translate';
export { matchesAccelerator, parseAccelerator } from './accelerator';
export { OUTLINE_VIEW_ID } from './outline-view';
export { textKind, textStateSchema, type TextState } from './text-kind';

export const rendererModule: RendererModule = {
  id: 'workspace',
  register(registry) {
    registry.registerTabKind(textKind);
    for (const setting of tabSettingDefinitions) registry.registerSetting(setting);
    registry.registerTranslations('text', 'en', {
      title: 'Text',
      editorLabel: 'Text editor',
    });
    registry.registerTranslations('workspace', 'en', {
      toolbar: 'Workbench',
      newTab: 'New {{title}}',
      tabMenu: 'Tab actions',
      tabActions: 'Actions for {{title}}',
      moveToNewWindow: 'Move to new window',
      moveToWindow: 'Move to window {{id}}',
      closeTabNamed: 'Close {{title}}',
      unsaved: 'Unsaved changes',
      moveFailed: 'Could not move the tab: {{message}}',
      renderFailed: 'This tab could not be shown: {{message}}',
      crashedPlaceholder:
        'This tab was not loaded because its window stopped working last time. Your unsaved changes are kept.',
      loadTab: 'Load tab',
      cannotSaveAll:
        '"{{title}}" cannot be saved from here. Save or close it, then close the window again.',
      unknownKind: 'Unknown tab kind: {{kind}}',
      windowLabel: 'Window {{id}}',
      notReady: 'The window is still starting.',
      notAFile: 'Not a file: {{path}}',
      noHandler: 'No tab kind can open {{name}}.',
      unknownCommand: 'Unknown command: {{id}}',
      unknownView: 'Unknown sidebar view: {{id}}',
      noTabs: 'No open tabs',
      save: 'Save',
      saveAll: 'Save all',
      dontSave: "Don't save",
      cancel: 'Cancel',
      closeDirtyMessage: 'Save changes to {{title}} before closing?',
      closeDirtyDetail: 'Your changes are lost if you do not save them.',
      closeWindowMessage_one: 'This window has {{count}} tab with unsaved changes.',
      closeWindowMessage_other: 'This window has {{count}} tabs with unsaved changes.',
      closeWindowDetail: 'Save them before the window closes?',
      activityBar: 'Sidebar views',
      resizeSidebar: 'Resize sidebar',
      quickPickEmpty: 'No matches',
      quickPickError: 'Could not load the list: {{message}}',
      outline: 'Outline',
      outlineTree: 'Outline of the active tab',
      outlineNoTab: 'Open a tab to see its outline.',
      outlineUnsupported: 'This tab has no outline.',
      outlineEmpty: 'No headings or symbols yet.',
      close: 'Close',
      closeOthers: 'Close others',
      closeLeft: 'Close to the left',
      closeRight: 'Close to the right',
      closeAll: 'Close all',
      duplicateTab: 'Duplicate',
      renameTab: 'Rename tab',
      renamePlaceholder: 'Type a name for the tab',
      renameTo: 'Rename to "{{name}}"',
      renameReset: 'Use the automatic name',
      saveAllAndClose: 'Save all and close',
      closeWithoutSaving: 'Close without saving',
      closeTabsMessage_one: 'Close {{count}} tab?',
      closeTabsMessage_other: 'Close {{count}} tabs?',
      closeLossUnsaved: '{{title}} has unsaved changes',
      closeLossRisk: '{{title}}: {{label}}',
      closeLossMore_one: 'and {{count}} more',
      closeLossMore_other: 'and {{count}} more',
      cannotSaveAllTabs: '"{{title}}" cannot be saved from here. Save or close it, then try again.',
      mergeWindows: 'Merge all windows',
      mergeDone_one: 'Merged {{count}} window into this one.',
      mergeDone_other: 'Merged {{count}} windows into this one.',
      mergeFailed_one: '{{count}} window could not be merged.',
      mergeFailed_other: '{{count}} windows could not be merged.',
      allTabs: 'All tabs',
      allTabsMenu: 'All tabs in this group',
      setting: {
        tabsWrap: 'Wrap tabs onto more rows',
        tabsMaxRows: 'Most tab rows',
      },
      command: {
        newMarkdown: 'New Markdown tab',
        newCode: 'New code tab',
        openFile: 'Open file',
        addProjectFolder: 'Add project folder',
        save: 'Save',
        saveAs: 'Save as',
        closeTab: 'Close tab',
        duplicateTab: 'Duplicate tab',
        renameTab: 'Rename tab',
        toggleSidebar: 'Toggle sidebar',
        splitRight: 'Split right',
        splitDown: 'Split down',
        focusNextGroup: 'Focus next group',
        focusPreviousGroup: 'Focus previous group',
        toggleDistractionFree: 'Toggle distraction-free mode',
        mergeWindows: 'Merge all windows',
        toggleTabWrap: 'Toggle tab wrapping',
      },
    });
  },
};
