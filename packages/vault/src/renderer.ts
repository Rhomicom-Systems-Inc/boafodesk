import type { BoafodeskApi, RendererModule } from '@boafodesk/contracts';
import { vaultCommands, VaultStatusTracker } from './commands';
import { importSessionsCommand } from './import-command';

const translations = {
  createVault: 'Vault: Create master-password vault',
  unlockVault: 'Vault: Unlock',
  lockVault: 'Vault: Lock',
  changePassword: 'Vault: Change master password',
  exportSecrets: 'Vault: Export secrets',
  importSecrets: 'Vault: Import secrets',
  importSessions: 'Import sessions from another app…',
  importPlaceholder: 'Choose where to import sessions from',
  importDetected: '{{name}} ({{count}} entries)',
  importChooseFileZilla: 'Choose a FileZilla file…',
  importChoosePutty: 'Choose a PuTTY sessions folder or file…',
  importChooseMobaXterm: 'Choose a MobaXterm file…',
  importChooseTabby: 'Choose a Tabby file…',
  importOk: 'OK',
  importFailed: 'The sessions could not be imported.',
  importDone:
    'Imported {{profiles}} SSH sessions and {{sites}} FTP sites. {{secrets}} passwords saved to the vault.',
  importSkippedHeading: 'Not imported or incomplete ({{count}}):',
  importSkippedMore: 'and {{count}} more',
  statusLocked: 'Vault locked',
  createTitle: 'Create a master-password vault',
  createHelp:
    'Saved passwords and passphrases will be encrypted with this master password. It cannot be recovered if you forget it.',
  createMoves:
    'Passwords and passphrases saved so far move into the vault and are encrypted with this master password. It cannot be recovered if you forget it.',
  unlockTitle: 'Unlock the vault',
  changeTitle: 'Change the master password',
  changeHelp: 'Terminal scrollback saved before the change will not be restored.',
  exportTitle: 'Export secrets',
  exportHelp:
    'Every saved password and passphrase is written to a file encrypted with this passphrase.',
  importTitle: 'Import secrets',
  importHelp: 'Choose an export file next. Its secrets replace saved ones with the same name.',
  masterPassword: 'Master password',
  currentPassword: 'Current master password',
  newPassword: 'New master password',
  confirmPassword: 'Confirm master password',
  passphrase: 'Export passphrase',
  confirmPassphrase: 'Confirm export passphrase',
  create: 'Create vault',
  unlock: 'Unlock',
  change: 'Change password',
  export: 'Export',
  import: 'Import',
  cancel: 'Cancel',
  showPassword: 'Show',
  hidePassword: 'Hide',
  required: 'Enter the password.',
  tooShort: 'Use at least {{count}} characters.',
  mismatch: 'The two entries do not match.',
  wrongPassword: 'Wrong master password.',
  wrongPassphrase: 'Wrong passphrase, or the file was changed.',
  failed: 'The request failed. Try again.',
  created: 'Vault created',
  unlocked: 'Vault unlocked',
  locked: 'Vault locked',
  passwordChanged: 'Master password changed',
  exported: 'Secrets exported to {{path}}',
  imported: 'Imported {{count}} secrets',
};

function preloadApi(): BoafodeskApi {
  return (window as unknown as { boafodesk: BoafodeskApi }).boafodesk;
}

const tracker = new VaultStatusTracker(preloadApi);

export const rendererModule: RendererModule = {
  id: 'vault',
  register(registry) {
    registry.registerTranslations('vault', 'en', translations);
    for (const command of vaultCommands(preloadApi, tracker)) registry.registerCommand(command);
    registry.registerCommand(importSessionsCommand(preloadApi));
    // Lives as long as the window.
    if (typeof window !== 'undefined') tracker.start();
  },
  activate(services) {
    // Shows "Vault locked" from startup, not only after the first command.
    tracker.attach(services);
  },
};
