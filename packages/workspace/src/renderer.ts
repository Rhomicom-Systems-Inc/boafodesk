import type { RendererModule } from '@boafodesk/contracts';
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
      closeTab: 'Close tab',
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
      command: {
        newMarkdown: 'New Markdown tab',
        newCode: 'New code tab',
        openFile: 'Open file',
        addProjectFolder: 'Add project folder',
        save: 'Save',
        saveAs: 'Save as',
        closeTab: 'Close tab',
        toggleSidebar: 'Toggle sidebar',
        splitRight: 'Split right',
        splitDown: 'Split down',
        focusNextGroup: 'Focus next group',
        focusPreviousGroup: 'Focus previous group',
        toggleDistractionFree: 'Toggle distraction-free mode',
      },
    });
  },
};
