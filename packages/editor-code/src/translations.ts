import type { TranslationResources } from '@boafodesk/contracts';

export const NAMESPACE = 'editor-code';

export const enTranslations: TranslationResources = {
  title: 'Code',
  editorLabel: 'Code editor',
  loading: 'Loading file',
  loadFailed: 'This file could not be opened: {{message}}',
  backupUnavailable:
    'This document is too large to back up. Unsaved changes will be lost if the app closes unexpectedly.',
  languageFailed: 'Could not load syntax highlighting for {{name}}.',
  changedOnDisk: 'This file changed on disk.',
  deletedFromDisk: 'This file was deleted from disk.',
  reload: 'Reload',
  keepMine: 'Keep my version',
  keep: 'Keep',
  closeTab: 'Close tab',
  closeFailed: 'Could not close the tab: {{message}}',
  reloadFailed: 'Could not reload the file: {{message}}',
  conflictMessage: 'This file changed on disk since you opened it.',
  conflictDetail: 'Overwrite replaces the version on disk with yours.',
  overwrite: 'Overwrite',
  cancel: 'Cancel',
  saveFailed: 'Could not save: {{message}}',
  goToLine: 'Go to line',
  goToLinePlaceholder: 'Type a line number, or line:column',
  goToLineItem: 'Go to line {{line}}',
  goToLineColumnItem: 'Go to line {{line}}, column {{column}}',
  toggleWordWrap: 'Toggle word wrap',
  toolbarLabel: 'Code editor actions',
  preview: 'Preview',
  previewHint: 'Show this file in a preview next to the editor',
  openPreview: 'Open preview',
  previewFailed: 'Could not open the preview: {{message}}',
  'setting.fontSize': 'Code editor font size',
  'setting.tabSize': 'Code editor tab size',
  'setting.wordWrap': 'Code editor word wrap',
};
