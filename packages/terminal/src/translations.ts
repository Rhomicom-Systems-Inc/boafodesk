import type { TranslationResources } from '@kentedesk/contracts';

export const NAMESPACE = 'terminal';

export const enTranslations: TranslationResources = {
  title: 'Terminal',
  exited: 'Process exited with code {{code}}',
  ended: 'Session ended',
  error: 'Terminal error: {{message}}',
  restored: 'Restored from your last session. This is a new shell.',
  pasteTitle: 'Paste {{count}} lines?',
  pasteDescription: 'The shell runs each line as it arrives. Check the text first.',
  pasteConfirm: 'Paste',
  pasteCancel: 'Cancel',
  newTerminal: 'New terminal',
  newTerminalWithShell: 'New terminal with shell...',
  splitRight: 'Split terminal right',
  splitDown: 'Split terminal down',
  chooseShell: 'Choose a shell',
  shellsFailed: 'Could not list shells: {{message}}',
  'setting.fontSize': 'Terminal font size',
  'setting.fontFamily': 'Terminal font family',
  'setting.restoreScrollback': 'Restore terminal scrollback after a restart',
  'setting.defaultShell': 'Default shell for new terminals',
};
