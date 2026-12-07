import type { KentedeskApi, RendererModule } from '@kentedesk/contracts';
import { vaultCommands, VaultStatusTracker } from './commands';

const translations = {
  createVault: 'Vault: Create master-password vault',
  unlockVault: 'Vault: Unlock',
  lockVault: 'Vault: Lock',
  changePassword: 'Vault: Change master password',
  exportSecrets: 'Vault: Export secrets',
  importSecrets: 'Vault: Import secrets',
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

function preloadApi(): KentedeskApi {
  return (window as unknown as { kentedesk: KentedeskApi }).kentedesk;
}

const tracker = new VaultStatusTracker(preloadApi);

export const rendererModule: RendererModule = {
  id: 'vault',
  register(registry) {
    registry.registerTranslations('vault', 'en', translations);
    for (const command of vaultCommands(preloadApi, tracker)) registry.registerCommand(command);
    // Lives as long as the window.
    if (typeof window !== 'undefined') tracker.start();
  },
  activate(services) {
    // Shows "Vault locked" from startup, not only after the first command.
    tracker.attach(services);
  },
};
