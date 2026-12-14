import type { FtpSecurity, BoafodeskApi, SshProfile, TransferSite } from '@boafodesk/contracts';
import { button, el, errorText, field, type Translate } from './dom';
import type { TransferTarget } from './tab-state';

/** Quick-connect protocols. The three FTP ones differ only in their security. */
export type QuickProtocol = 'sftp' | 'ftp' | 'ftps-explicit' | 'ftps-implicit';

const FTP_SECURITY: Record<Exclude<QuickProtocol, 'sftp'>, FtpSecurity> = {
  ftp: 'none',
  'ftps-explicit': 'explicit',
  'ftps-implicit': 'implicit',
};

export interface QuickConnectFields {
  readonly protocol: QuickProtocol;
  readonly host: string;
  readonly port: string;
  readonly username: string;
  /** Private key file for SFTP. Ignored for FTP. */
  readonly keyFile?: string;
}

/** Turns the quick-connect fields into a target, or null if the host or port is not usable. */
export function quickConnectTarget(fields: QuickConnectFields): TransferTarget | null {
  const host = fields.host.trim();
  const username = fields.username.trim();
  const portText = fields.port.trim();
  if (host === '' || /\s/.test(host)) return null;
  let port: number | undefined;
  if (portText !== '') {
    port = Number(portText);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  }
  const common = {
    host,
    ...(port !== undefined ? { port } : {}),
    ...(username !== '' ? { username } : {}),
  };
  if (fields.protocol === 'sftp') {
    const keyFile = fields.keyFile?.trim() ?? '';
    return {
      protocol: 'sftp',
      target: { ...common, ...(keyFile !== '' ? { identityFile: keyFile } : {}) },
    };
  }
  return { protocol: 'ftp', target: { ...common, security: FTP_SECURITY[fields.protocol] } };
}

export interface StartScreenOptions {
  readonly api: BoafodeskApi;
  readonly t: Translate;
  connect(target: TransferTarget, remoteDir?: string): void;
  /** Runs the import of sessions saved by other apps. New sites and profiles arrive as change events. */
  importSessions(): Promise<void>;
}

/**
 * What a transfer tab shows before it connects: saved FTP sites, SSH
 * profiles, a quick-connect form and a small editor for FTP sites.
 */
export class StartScreen {
  readonly element: HTMLElement;
  private readonly errorLine: HTMLElement;
  private readonly sitesList: HTMLUListElement;
  private readonly profilesList: HTMLUListElement;
  private readonly editorHost: HTMLElement;
  private readonly subscriptions: (() => void)[] = [];
  private sites: TransferSite[] = [];

  constructor(private readonly options: StartScreenOptions) {
    const { t, api } = options;
    this.errorLine = el('p', { class: 'kd-sftp-error', role: 'alert' });
    this.sitesList = el('ul', { class: 'kd-transfer-targets', 'aria-label': t('sitesLabel') });
    this.profilesList = el('ul', {
      class: 'kd-transfer-targets',
      'aria-label': t('profilesLabel'),
    });
    this.editorHost = el('div', {});
    const addSiteBtn = button(t('addSite'), () => this.editSite(null, addSiteBtn));
    const importBtn = button(t('importSessions'), () => {
      options.importSessions().catch((error: unknown) => this.showError(errorText(error)));
    });
    this.element = el(
      'div',
      { class: 'kd-transfer-start' },
      this.errorLine,
      el('h2', { class: 'kd-transfer-heading' }, t('quickConnect')),
      this.quickConnectForm(),
      el(
        'section',
        { 'aria-label': t('sitesLabel') },
        el(
          'div',
          { class: 'kd-sftp-row' },
          el('h2', { class: 'kd-transfer-heading' }, t('sitesLabel')),
          addSiteBtn,
          importBtn,
        ),
        this.editorHost,
        this.sitesList,
      ),
      el(
        'section',
        { 'aria-label': t('profilesLabel') },
        el('h2', { class: 'kd-transfer-heading' }, t('profilesLabel')),
        this.profilesList,
      ),
    );
    this.subscriptions.push(
      api.on('transfer:sitesChanged', () => void this.loadSites()),
      api.on('ssh:profilesChanged', () => void this.loadProfiles()),
    );
  }

  load(): Promise<void> {
    return Promise.all([this.loadSites(), this.loadProfiles()]).then(() => undefined);
  }

  showError(message: string): void {
    this.errorLine.textContent = message;
  }

  dispose(): void {
    for (const unsubscribe of this.subscriptions) unsubscribe();
  }

  private async loadSites(): Promise<void> {
    try {
      this.sites = await this.options.api.invoke('transfer:sites:list');
      this.renderSites();
    } catch (error) {
      this.showError(errorText(error));
    }
  }

  private async loadProfiles(): Promise<void> {
    try {
      const profiles = await this.options.api.invoke('ssh:profiles:list');
      this.renderProfiles(profiles);
    } catch (error) {
      this.showError(errorText(error));
    }
  }

  private renderSites(): void {
    const { t } = this.options;
    const sorted = [...this.sites].sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
    );
    if (sorted.length === 0) {
      this.sitesList.replaceChildren(el('li', { class: 'kd-sftp-empty' }, t('noSites')));
      return;
    }
    this.sitesList.replaceChildren(
      ...sorted.map((site) => {
        const summary = `${site.username ?? t('anonymous')}@${site.host}${site.port ? `:${site.port}` : ''}`;
        const connectBtn = button(
          t('connect'),
          () =>
            this.options.connect(
              { protocol: 'ftp', target: { siteId: site.id } },
              site.remoteDir !== undefined && site.remoteDir !== '' ? site.remoteDir : undefined,
            ),
          'kd-btn-primary',
        );
        connectBtn.setAttribute('aria-label', t('connectTo', { name: site.name }));
        const editBtn = button(t('edit'), () => this.editSite(site, editBtn));
        editBtn.setAttribute('aria-label', t('editSite', { name: site.name }));
        editBtn.dataset['siteId'] = site.id;
        const deleteBtn = button(t('delete'), () => void this.deleteSite(site));
        deleteBtn.setAttribute('aria-label', t('deleteSite', { name: site.name }));
        return el(
          'li',
          { class: 'kd-transfer-target' },
          el('span', { class: 'kd-sftp-name' }, site.name),
          el('span', { class: 'kd-sftp-size' }, `${summary} ${t(`security.${site.security}`)}`),
          connectBtn,
          editBtn,
          deleteBtn,
        );
      }),
    );
  }

  private renderProfiles(profiles: readonly SshProfile[]): void {
    const { t } = this.options;
    const sorted = [...profiles].sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
    );
    if (sorted.length === 0) {
      this.profilesList.replaceChildren(el('li', { class: 'kd-sftp-empty' }, t('noProfiles')));
      return;
    }
    this.profilesList.replaceChildren(
      ...sorted.map((profile) => {
        const connectBtn = button(
          t('connect'),
          () => this.options.connect({ protocol: 'sftp', target: { profileId: profile.id } }),
          'kd-btn-primary',
        );
        connectBtn.setAttribute('aria-label', t('connectTo', { name: profile.name }));
        return el(
          'li',
          { class: 'kd-transfer-target' },
          el('span', { class: 'kd-sftp-name' }, profile.name),
          el(
            'span',
            { class: 'kd-sftp-size' },
            `${profile.username ? `${profile.username}@` : ''}${profile.host}:${profile.port}`,
          ),
          connectBtn,
        );
      }),
    );
  }

  private quickConnectForm(): HTMLFormElement {
    const { t } = this.options;
    const protocol = el('select', { class: 'kd-sftp-input' });
    for (const value of ['sftp', 'ftp', 'ftps-explicit', 'ftps-implicit'] as const) {
      protocol.append(el('option', { value }, t(`protocol.${value}`)));
    }
    const host = el('input', {
      type: 'text',
      class: 'kd-sftp-input',
      spellcheck: 'false',
      maxlength: '255',
    });
    const port = el('input', {
      type: 'text',
      inputmode: 'numeric',
      class: 'kd-sftp-input kd-transfer-port',
      spellcheck: 'false',
    });
    const username = el('input', {
      type: 'text',
      class: 'kd-sftp-input',
      spellcheck: 'false',
      maxlength: '255',
    });
    const error = el('p', { class: 'kd-sftp-error', role: 'alert' });
    const keyFile = el('input', {
      type: 'text',
      class: 'kd-sftp-input kd-transfer-key-file',
      spellcheck: 'false',
      maxlength: '4096',
      placeholder: t('keyFilePlaceholder'),
    });
    const browseKey = button(t('browseKeyFile'), () => {
      this.options.api.invoke('ssh:pickKeyFile', {}).then(
        ({ path }) => {
          if (path !== null) keyFile.value = path;
        },
        (pickError: unknown) => (error.textContent = errorText(pickError)),
      );
    });
    const keyRow = el('div', { class: 'kd-sftp-row' }, field(t('keyFile'), keyFile), browseKey);
    const warning = el(
      'p',
      { class: 'kd-transfer-warning', role: 'note', hidden: '' },
      t('plainFtpWarning'),
    );
    const updateWarning = (): void => {
      warning.hidden = protocol.value !== 'ftp';
      keyRow.hidden = protocol.value !== 'sftp';
    };
    protocol.addEventListener('change', updateWarning);
    const form = el(
      'form',
      { class: 'kd-transfer-form', 'aria-label': t('quickConnect'), novalidate: '' },
      el(
        'div',
        { class: 'kd-sftp-row' },
        field(t('protocol'), protocol),
        field(t('host'), host),
        field(t('port'), port),
        field(t('username'), username),
        el(
          'button',
          { type: 'submit', class: 'kd-btn kd-sftp-button kd-btn-primary' },
          t('connect'),
        ),
      ),
      keyRow,
      warning,
      error,
    );
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const target = quickConnectTarget({
        protocol: protocol.value as QuickProtocol,
        host: host.value,
        port: port.value,
        username: username.value,
        keyFile: keyFile.value,
      });
      if (!target) {
        error.textContent = t('invalidTarget');
        return;
      }
      error.textContent = '';
      this.options.connect(target);
    });
    updateWarning();
    return form;
  }

  /** Shows the site editor for a new site (null) or an existing one. */
  private editSite(site: TransferSite | null, trigger?: HTMLElement): void {
    const returnTo =
      trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    const { t, api } = this.options;
    const name = el('input', { type: 'text', class: 'kd-sftp-input', maxlength: '255' });
    const host = el('input', {
      type: 'text',
      class: 'kd-sftp-input',
      spellcheck: 'false',
      maxlength: '255',
    });
    const port = el('input', {
      type: 'text',
      inputmode: 'numeric',
      class: 'kd-sftp-input kd-transfer-port',
    });
    const security = el('select', { class: 'kd-sftp-input' });
    for (const value of ['explicit', 'implicit', 'none'] as const) {
      security.append(el('option', { value }, t(`security.${value}`)));
    }
    const username = el('input', {
      type: 'text',
      class: 'kd-sftp-input',
      spellcheck: 'false',
      maxlength: '255',
    });
    const remoteDir = el('input', {
      type: 'text',
      class: 'kd-sftp-input',
      spellcheck: 'false',
      maxlength: '4096',
    });
    const password = el('input', {
      type: 'password',
      class: 'kd-sftp-input',
      autocomplete: 'off',
      maxlength: '4096',
    });
    const forget = el('input', { type: 'checkbox' });
    const warning = el('p', { class: 'kd-transfer-warning', role: 'note' }, t('plainFtpWarning'));
    const error = el('p', { class: 'kd-sftp-error', role: 'alert' });
    if (site) {
      name.value = site.name;
      host.value = site.host;
      port.value = site.port !== undefined ? String(site.port) : '';
      security.value = site.security;
      username.value = site.username ?? '';
      remoteDir.value = site.remoteDir ?? '';
    }
    const updateWarning = (): void => {
      warning.hidden = security.value !== 'none';
    };
    security.addEventListener('change', updateWarning);
    updateWarning();
    const close = (): void => {
      this.editorHost.replaceChildren();
      if (returnTo?.isConnected) returnTo.focus();
    };
    const form = el(
      'form',
      {
        class: 'kd-transfer-form kd-sftp-notice',
        'aria-label': site ? t('editSite', { name: site.name }) : t('addSite'),
        novalidate: '',
      },
      field(t('siteName'), name),
      field(t('host'), host),
      field(t('port'), port),
      field(t('security'), security),
      warning,
      field(t('usernameOptional'), username),
      field(t('remoteDir'), remoteDir),
      field(t(site?.hasPassword ? 'passwordReplace' : 'passwordOptional'), password),
      ...(site?.hasPassword ? [field(t('forgetPassword'), forget)] : []),
      error,
      el(
        'div',
        { class: 'kd-sftp-row' },
        el('button', { type: 'submit', class: 'kd-btn kd-sftp-button kd-btn-primary' }, t('save')),
        button(t('cancel'), close),
      ),
    );
    form.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      close();
    });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const portText = port.value.trim();
      const portNumber = portText === '' ? undefined : Number(portText);
      if (name.value.trim() === '' || host.value.trim() === '' || /\s/.test(host.value.trim())) {
        error.textContent = t('siteMissing');
        return;
      }
      if (
        portNumber !== undefined &&
        (!Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535)
      ) {
        error.textContent = t('invalidPort');
        return;
      }
      const next: TransferSite = {
        id: site?.id ?? crypto.randomUUID(),
        name: name.value.trim(),
        folder: site?.folder ?? '',
        host: host.value.trim(),
        security: security.value as FtpSecurity,
        hasPassword: site?.hasPassword ?? false,
        ...(portNumber !== undefined ? { port: portNumber } : {}),
        ...(username.value.trim() !== '' ? { username: username.value.trim() } : {}),
        ...(remoteDir.value.trim() !== '' ? { remoteDir: remoteDir.value.trim() } : {}),
        ...(site?.maxConnections !== undefined ? { maxConnections: site.maxConnections } : {}),
      };
      const passwordChange =
        password.value !== ''
          ? { password: password.value }
          : forget.checked
            ? { password: null }
            : {};
      api.invoke('transfer:sites:save', { site: next, ...passwordChange }).then(
        async () => {
          this.editorHost.replaceChildren();
          await this.loadSites();
          if (returnTo?.isConnected) returnTo.focus();
          else {
            this.sitesList.querySelector<HTMLElement>(`button[data-site-id="${next.id}"]`)?.focus();
          }
        },
        (failure: unknown) => {
          error.textContent = errorText(failure);
        },
      );
    });
    this.editorHost.replaceChildren(form);
    name.focus();
  }

  private async deleteSite(site: TransferSite): Promise<void> {
    const { t, api } = this.options;
    try {
      const { response } = await api.invoke('dialog:message', {
        type: 'warning',
        message: t('deleteSiteConfirm', { name: site.name }),
        buttons: [t('delete'), t('cancel')],
        defaultId: 1,
        cancelId: 1,
      });
      if (response !== 0) return;
      await api.invoke('transfer:sites:delete', { id: site.id });
      await this.loadSites();
    } catch (error) {
      this.showError(errorText(error));
    }
  }
}
