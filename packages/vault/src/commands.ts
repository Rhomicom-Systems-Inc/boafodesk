import type { Command, BoafodeskApi, VaultStatus, WorkbenchServices } from '@boafodesk/contracts';
import {
  showPasswordDialog,
  type PasswordDialogOptions,
  type PasswordValidationError,
} from './password-dialog';

/** The shortest master password or export passphrase main accepts. */
export const MIN_PASSWORD_LENGTH = 8;
export const STATUS_ITEM_ID = 'vault';

type Translate = (key: string, values?: Record<string, string | number>) => string;
type ShowDialog = (options: PasswordDialogOptions) => Promise<boolean>;

/**
 * Tracks the vault status in this window and shows a status bar item while
 * the vault is locked.
 *
 * A renderer module gets no workbench services at startup, so the status
 * item appears once the workbench first hands services to one of the vault
 * commands (when the command palette lists them, or a command runs).
 */
export class VaultStatusTracker {
  private current: VaultStatus | null = null;
  private services: WorkbenchServices | null = null;

  constructor(private readonly api: () => BoafodeskApi) {}

  /** Subscribes to vault:changed and asks main for the current status. */
  start(): () => void {
    const stop = this.api().on('vault:changed', (status) => this.update(status));
    this.refresh().catch((error: unknown) => {
      console.error('[vault] The vault status could not be read:', error);
    });
    return stop;
  }

  get status(): VaultStatus | null {
    return this.current;
  }

  attach(services: WorkbenchServices): void {
    if (this.services === services) return;
    this.services = services;
    this.render();
  }

  async refresh(): Promise<VaultStatus> {
    const status = await this.api().invoke('vault:status');
    this.update(status);
    return status;
  }

  update(status: VaultStatus): void {
    this.current = status;
    this.render();
  }

  private render(): void {
    if (!this.services || !this.current) return;
    const text = this.current.locked ? this.services.translate('vault:statusLocked') : null;
    this.services.setStatusItem(STATUS_ITEM_ID, text);
  }
}

function passwordRules(t: Translate, field: string, confirmField: string) {
  return (values: Readonly<Record<string, string>>): PasswordValidationError | null => {
    const value = values[field] ?? '';
    if (value.length < MIN_PASSWORD_LENGTH) {
      return { message: t('vault:tooShort', { count: MIN_PASSWORD_LENGTH }), fields: [field] };
    }
    if (value !== values[confirmField]) {
      return { message: t('vault:mismatch'), fields: [field, confirmField] };
    }
    return null;
  };
}

function required(t: Translate, field: string) {
  return (values: Readonly<Record<string, string>>): PasswordValidationError | null =>
    (values[field] ?? '') === '' ? { message: t('vault:required'), fields: [field] } : null;
}

/** The vault commands. `showDialog` is replaceable for tests. */
export function vaultCommands(
  api: () => BoafodeskApi,
  tracker: VaultStatusTracker,
  showDialog: ShowDialog = (options) => showPasswordDialog(options),
): Command[] {
  /** Hides a command whose action does not apply to the current status. Unknown status shows it. */
  const when =
    (applies: (status: VaultStatus) => boolean) =>
    (services: WorkbenchServices): boolean => {
      tracker.attach(services);
      const status = tracker.status;
      return status === null || applies(status);
    };

  const begin = (services: WorkbenchServices) => {
    tracker.attach(services);
    const t: Translate = (key, values) => services.translate(key, values);
    return {
      t,
      common: {
        cancelLabel: t('vault:cancel'),
        failedMessage: t('vault:failed'),
        showPasswordLabel: t('vault:showPassword'),
        hidePasswordLabel: t('vault:hidePassword'),
      },
    };
  };

  const secretsUsable = (s: VaultStatus) => s.backend !== 'none' && !s.locked;

  return [
    {
      id: 'vault.create',
      titleKey: 'vault:createVault',
      enabled: when((s) => !s.vaultExists),
      async run(services) {
        const { t, common } = begin(services);
        const status = tracker.status ?? (await tracker.refresh());
        const created = await showDialog({
          ...common,
          title: t('vault:createTitle'),
          description: status.backend === 'os' ? t('vault:createMoves') : t('vault:createHelp'),
          fields: [
            { id: 'password', label: t('vault:newPassword'), autocomplete: 'new-password' },
            { id: 'confirm', label: t('vault:confirmPassword'), autocomplete: 'new-password' },
          ],
          submitLabel: t('vault:create'),
          validate: passwordRules(t, 'password', 'confirm'),
          async submit(values) {
            tracker.update(await api().invoke('vault:create', { password: values.password ?? '' }));
            return null;
          },
        });
        if (created) services.showStatus(t('vault:created'));
      },
    },
    {
      id: 'vault.unlock',
      titleKey: 'vault:unlockVault',
      enabled: when((s) => s.locked),
      async run(services) {
        const { t, common } = begin(services);
        const unlocked = await showDialog({
          ...common,
          title: t('vault:unlockTitle'),
          fields: [
            { id: 'password', label: t('vault:masterPassword'), autocomplete: 'current-password' },
          ],
          submitLabel: t('vault:unlock'),
          validate: required(t, 'password'),
          async submit(values) {
            const result = await api().invoke('vault:unlock', { password: values.password ?? '' });
            tracker.update(result.status);
            return result.ok ? null : t('vault:wrongPassword');
          },
        });
        if (unlocked) services.showStatus(t('vault:unlocked'));
      },
    },
    {
      id: 'vault.lock',
      titleKey: 'vault:lockVault',
      enabled: when((s) => s.vaultExists && !s.locked),
      async run(services) {
        const { t } = begin(services);
        try {
          tracker.update(await api().invoke('vault:lock'));
          services.showStatus(t('vault:locked'));
        } catch {
          services.showStatus(t('vault:failed'));
        }
      },
    },
    {
      id: 'vault.changePassword',
      titleKey: 'vault:changePassword',
      enabled: when((s) => s.vaultExists),
      async run(services) {
        const { t, common } = begin(services);
        const changed = await showDialog({
          ...common,
          title: t('vault:changeTitle'),
          description: t('vault:changeHelp'),
          fields: [
            {
              id: 'current',
              label: t('vault:currentPassword'),
              autocomplete: 'current-password',
            },
            { id: 'password', label: t('vault:newPassword'), autocomplete: 'new-password' },
            { id: 'confirm', label: t('vault:confirmPassword'), autocomplete: 'new-password' },
          ],
          submitLabel: t('vault:change'),
          validate: (values) =>
            required(t, 'current')(values) ?? passwordRules(t, 'password', 'confirm')(values),
          async submit(values) {
            const result = await api().invoke('vault:changePassword', {
              oldPassword: values.current ?? '',
              newPassword: values.password ?? '',
            });
            return result.ok ? null : { message: t('vault:wrongPassword'), fields: ['current'] };
          },
        });
        if (changed) services.showStatus(t('vault:passwordChanged'));
      },
    },
    {
      id: 'vault.export',
      titleKey: 'vault:exportSecrets',
      enabled: when(secretsUsable),
      async run(services) {
        const { t, common } = begin(services);
        let savedTo: string | null = null;
        await showDialog({
          ...common,
          title: t('vault:exportTitle'),
          description: t('vault:exportHelp'),
          fields: [
            { id: 'passphrase', label: t('vault:passphrase'), autocomplete: 'new-password' },
            { id: 'confirm', label: t('vault:confirmPassphrase'), autocomplete: 'new-password' },
          ],
          submitLabel: t('vault:export'),
          validate: passwordRules(t, 'passphrase', 'confirm'),
          async submit(values) {
            const result = await api().invoke('vault:export', {
              passphrase: values.passphrase ?? '',
            });
            savedTo = result.path;
            return null;
          },
        });
        if (savedTo !== null) services.showStatus(t('vault:exported', { path: savedTo }));
      },
    },
    {
      id: 'vault.import',
      titleKey: 'vault:importSecrets',
      enabled: when(secretsUsable),
      async run(services) {
        const { t, common } = begin(services);
        let imported = 0;
        await showDialog({
          ...common,
          title: t('vault:importTitle'),
          description: t('vault:importHelp'),
          fields: [
            { id: 'passphrase', label: t('vault:passphrase'), autocomplete: 'current-password' },
          ],
          submitLabel: t('vault:import'),
          validate: required(t, 'passphrase'),
          async submit(values) {
            const result = await api().invoke('vault:import', {
              passphrase: values.passphrase ?? '',
            });
            if (!result.ok) return t('vault:wrongPassphrase');
            imported = result.imported;
            return null;
          },
        });
        if (imported > 0) services.showStatus(t('vault:imported', { count: imported }));
      },
    },
  ];
}
