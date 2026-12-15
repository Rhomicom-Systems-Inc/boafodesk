import type { BoafodeskApi, SshProfile, VncProfile, VncTarget } from '@boafodesk/contracts';
import { button, el, errorText, field, type Translate } from './dom';
import { checkTarget, parseRoute, routeValue } from './target';

export interface ConnectFormOptions {
  readonly api: BoafodeskApi;
  readonly t: Translate;
  readonly initial: VncTarget | null;
  readonly connect: (target: VncTarget) => void;
}

/**
 * The screen of a VNC tab without a session: the saved connections, a quick
 * connect form and an editor that saves a connection with an optional
 * password. The password is sent to main when saving and then forgotten.
 */
export class ConnectForm {
  readonly element: HTMLElement;
  private readonly list: HTMLUListElement;
  private readonly host: HTMLInputElement;
  private readonly port: HTMLInputElement;
  private readonly route: HTMLSelectElement;
  private readonly name: HTMLInputElement;
  private readonly password: HTMLInputElement;
  private readonly passwordHint: HTMLElement;
  private readonly clear: HTMLButtonElement;
  private readonly error: HTMLElement;
  private readonly editorTitle: HTMLElement;
  private profiles: VncProfile[] = [];
  private sshProfiles: SshProfile[] = [];
  private editing: VncProfile | null = null;
  private clearPassword = false;
  private readonly unsubscribe: (() => void)[] = [];
  private disposed = false;

  constructor(private readonly options: ConnectFormOptions) {
    const { api, t } = options;
    this.list = el('ul', { class: 'kd-vnc-profiles', 'aria-label': t('connectionsLabel') });
    this.host = el('input', { type: 'text', spellcheck: 'false', autocomplete: 'off' });
    this.port = el('input', { type: 'text', inputmode: 'numeric', placeholder: '5900' });
    this.route = el('select');
    this.name = el('input', { type: 'text', autocomplete: 'off' });
    this.password = el('input', { type: 'password', autocomplete: 'new-password' });
    this.passwordHint = el('p', { class: 'kd-vnc-hint' }, t('passwordOptionalHint'));
    this.clear = button(t('clearPassword'), () => {
      this.clearPassword = true;
      this.password.value = '';
      this.showPasswordHint();
    });
    this.clear.hidden = true;
    this.error = el('p', { class: 'kd-vnc-error', role: 'alert' });
    this.editorTitle = el('h3', {}, t('editorTitleNew'));

    const connectButton = el(
      'button',
      { type: 'submit', class: 'kd-btn kd-vnc-button kd-btn-primary' },
      t('connect'),
    );
    const save = button(t('saveConnection'), () => void this.save());
    const fresh = button(t('newProfile'), () => this.startEditing(null));
    const form = el(
      'form',
      { class: 'kd-vnc-form', novalidate: '' },
      this.editorTitle,
      field(t('name'), this.name),
      field(t('host'), this.host),
      field(t('port'), this.port),
      field(t('route'), this.route),
      field(t('password'), this.password),
      this.passwordHint,
      el('div', { class: 'kd-vnc-row' }, this.clear),
      this.error,
      el('div', { class: 'kd-vnc-row' }, connectButton, save, fresh),
    );
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      this.submit();
    });

    this.element = el(
      'div',
      { class: 'kd-vnc-start' },
      el(
        'section',
        { 'aria-label': t('connectionsLabel') },
        el('h2', { class: 'kd-vnc-heading' }, t('connectionsLabel')),
        this.list,
      ),
      el(
        'section',
        { 'aria-label': t('quickConnect') },
        el('h2', { class: 'kd-vnc-heading' }, t('quickConnect')),
        form,
      ),
    );

    this.unsubscribe.push(
      api.on('vnc:profilesChanged', () => void this.load()),
      api.on('ssh:profilesChanged', () => void this.load()),
    );
    this.fillRoutes();
    this.applyInitial();
  }

  /** The host field, for the first focus. */
  get firstField(): HTMLElement {
    return this.host;
  }

  dispose(): void {
    this.disposed = true;
    for (const off of this.unsubscribe.splice(0)) off();
  }

  async load(): Promise<void> {
    const { api } = this.options;
    try {
      const [vnc, ssh] = await Promise.all([
        api.invoke('vnc:profiles:list'),
        api.invoke('ssh:profiles:list'),
      ]);
      if (this.disposed) return;
      this.profiles = vnc;
      this.sshProfiles = ssh;
      if (this.editing) this.editing = vnc.find((item) => item.id === this.editing?.id) ?? null;
      this.renderList();
      this.fillRoutes();
      this.pendingRoute = null;
    } catch (error) {
      if (!this.disposed) this.showError(errorText(error));
    }
  }

  showError(message: string): void {
    this.error.textContent = message;
  }

  private applyInitial(): void {
    const { initial } = this.options;
    if (!initial) return;
    if ('profileId' in initial) {
      this.onProfilesLoaded = () => {
        const profile = this.profiles.find((item) => item.id === initial.profileId);
        if (profile) this.startEditing(profile);
      };
      return;
    }
    this.host.value = initial.host;
    this.port.value = String(initial.port);
    this.route.value = routeValue(initial.route);
    this.pendingRoute = routeValue(initial.route);
  }

  private onProfilesLoaded: (() => void) | null = null;
  /** The initial route, kept until the SSH sessions that list it have loaded. */
  private pendingRoute: string | null = null;

  private renderList(): void {
    const { t } = this.options;
    this.list.replaceChildren();
    if (this.profiles.length === 0) {
      this.list.append(el('li', { class: 'kd-vnc-muted' }, t('noProfiles')));
    }
    for (const profile of this.profiles) {
      const connect = button(
        t('connect'),
        () => this.options.connect({ profileId: profile.id }),
        'kd-btn-primary',
      );
      connect.setAttribute('aria-label', t('connectTo', { name: profile.name }));
      const edit = button(t('edit'), () => this.startEditing(profile));
      edit.setAttribute('aria-label', t('editProfile', { name: profile.name }));
      const remove = button(t('delete'), () => void this.remove(profile));
      remove.setAttribute('aria-label', t('deleteProfile', { name: profile.name }));
      this.list.append(
        el(
          'li',
          { class: 'kd-vnc-profile' },
          el(
            'span',
            { class: 'kd-vnc-profile-name' },
            profile.name,
            el('span', { class: 'kd-vnc-muted' }, ` ${profile.host}:${profile.port}`),
          ),
          connect,
          edit,
          remove,
        ),
      );
    }
    const callback = this.onProfilesLoaded;
    this.onProfilesLoaded = null;
    callback?.();
  }

  private fillRoutes(): void {
    const { t } = this.options;
    const current = this.pendingRoute ?? (this.route.value || 'direct');
    this.route.replaceChildren(el('option', { value: 'direct' }, t('routeDirect')));
    for (const profile of this.sshProfiles) {
      this.route.append(
        el('option', { value: `ssh:${profile.id}` }, t('routeSsh', { name: profile.name })),
      );
    }
    const known = [...this.route.options].some((option) => option.value === current);
    this.route.value = known ? current : 'direct';
  }

  private startEditing(profile: VncProfile | null): void {
    const { t } = this.options;
    this.editing = profile;
    this.clearPassword = false;
    this.password.value = '';
    this.error.textContent = '';
    this.editorTitle.textContent = profile
      ? t('editorTitleEdit', { name: profile.name })
      : t('editorTitleNew');
    this.name.value = profile?.name ?? '';
    this.host.value = profile?.host ?? '';
    this.port.value = profile ? String(profile.port) : '';
    this.route.value = profile ? routeValue(profile.route) : 'direct';
    this.showPasswordHint();
  }

  private showPasswordHint(): void {
    const { t } = this.options;
    const saved = this.editing?.hasPassword === true;
    this.clear.hidden = !saved || this.clearPassword;
    this.passwordHint.textContent = this.clearPassword
      ? t('passwordWillClear')
      : saved
        ? t('passwordSavedHint')
        : t('passwordOptionalHint');
  }

  private check(): Extract<VncTarget, { host: string }> | null {
    const result = checkTarget({
      host: this.host.value,
      port: this.port.value,
      route: this.route.value,
    });
    if (!result.ok) {
      this.error.textContent = this.options.t(`error.${result.error}`);
      return null;
    }
    this.error.textContent = '';
    return result.target;
  }

  private submit(): void {
    const target = this.check();
    if (target) this.options.connect(target);
  }

  private async save(): Promise<void> {
    const { api, t } = this.options;
    const target = this.check();
    if (!target) return;
    const name = this.name.value.trim();
    if (name === '') {
      this.error.textContent = t('error.name');
      return;
    }
    const route = parseRoute(this.route.value);
    if (!route) return;
    const profile: VncProfile = {
      id: this.editing?.id ?? crypto.randomUUID(),
      name,
      folder: this.editing?.folder ?? '',
      host: target.host,
      port: target.port,
      route,
      hasPassword: false,
    };
    const typed = this.password.value;
    // A string saves the password, null deletes it, absent keeps it.
    const password = typed !== '' ? typed : this.clearPassword ? null : undefined;
    try {
      const saved = await api.invoke('vnc:profiles:save', {
        profile,
        ...(password !== undefined ? { password } : {}),
      });
      this.password.value = '';
      this.clearPassword = false;
      await this.load();
      this.startEditing(this.profiles.find((item) => item.id === saved.id) ?? saved);
    } catch (error) {
      this.showError(errorText(error));
    }
  }

  private async remove(profile: VncProfile): Promise<void> {
    const { api, t } = this.options;
    try {
      const { response } = await api.invoke('dialog:message', {
        type: 'warning',
        message: t('deleteConfirm', { name: profile.name }),
        detail: t('deleteDetail'),
        buttons: [t('delete'), t('cancel')],
        defaultId: 1,
        cancelId: 1,
      });
      if (response !== 0) return;
      await api.invoke('vnc:profiles:delete', { profileId: profile.id });
      if (this.editing?.id === profile.id) this.startEditing(null);
      await this.load();
    } catch (error) {
      this.showError(errorText(error));
    }
  }
}
