import type {
  BoafodeskApi,
  SshProfile,
  TabContext,
  TabInstance,
  TabKind,
} from '@boafodesk/contracts';
import { el, errorText, boafodesk, IMPORT_SESSIONS_COMMAND, uniqueId } from './dom';
import { createForwardForm, describeForward } from './forwards';
import {
  draftFromProfile,
  emptyDraft,
  secretChange,
  validateProfileDraft,
  type JumpDraft,
  type ProfileDraft,
} from './profile-draft';
import { profileTabStateSchema, type ProfileTabState } from './tab-state';
import './ssh.css';

export const PROFILE_KIND_ID = 'ssh-profile';

interface TextField {
  readonly row: HTMLElement;
  readonly input: HTMLInputElement;
  readonly error: HTMLElement;
}

interface ErrorSlot {
  readonly slot: HTMLElement;
  readonly input: HTMLInputElement | null;
}

export function mountProfileEditor(
  host: HTMLElement,
  initial: ProfileTabState,
  context: TabContext,
  api: BoafodeskApi = boafodesk(),
): TabInstance<ProfileTabState> {
  const t = (key: string, values?: Record<string, string | number>): string =>
    context.t(`ssh:${key}`, values);
  const state: ProfileTabState = { ...initial };
  let draft: ProfileDraft = emptyDraft(state.profileId ?? crypto.randomUUID());
  let dirty = false;
  let disposed = false;
  let saving = false;
  const errorSlots = new Map<string, ErrorSlot>();
  let fillRow: HTMLElement | null = null;
  let offProfilesChanged: (() => void) | null = null;

  const root = el('div', { class: 'kd-ssh kd-ssh-editor' });
  const form = el('form', { class: 'kd-ssh-form', novalidate: '' });
  const message = el('p', { class: 'kd-ssh-message', role: 'status' });
  root.append(el('p', { class: 'kd-ssh-muted' }, t('profileLoading')));
  host.append(root);

  const markDirty = (): void => {
    if (dirty) return;
    dirty = true;
    context.setDirty(true);
  };

  function textField(
    key: string,
    label: string,
    value: string,
    options: {
      type?: string;
      hint?: string;
      autocomplete?: string;
      onInput: (value: string) => void;
    },
  ): TextField {
    const id = uniqueId('kd-ssh-pf');
    const errorId = `${id}-error`;
    const hintId = options.hint ? `${id}-hint` : null;
    const input = el('input', {
      id,
      type: options.type ?? 'text',
      value,
      autocomplete: options.autocomplete ?? 'off',
      spellcheck: 'false',
      'data-focus-key': key,
      'aria-describedby': hintId ? `${hintId} ${errorId}` : errorId,
    });
    input.value = value;
    input.addEventListener('input', () => {
      options.onInput(input.value);
      markDirty();
    });
    const error = el('div', { id: errorId, class: 'kd-ssh-error' });
    errorSlots.set(key, { slot: error, input });
    const row = el('div', { class: 'kd-ssh-field' }, el('label', { for: id }, label), input);
    if (options.hint && hintId) {
      row.append(el('div', { id: hintId, class: 'kd-ssh-hint' }, options.hint));
    }
    row.append(error);
    return { row, input, error };
  }

  function showErrors(errors: Readonly<Record<string, string>>): void {
    for (const [key, { slot, input }] of errorSlots) {
      const errorKey = errors[key];
      slot.textContent = errorKey ? t(errorKey) : '';
      if (input) input.setAttribute('aria-invalid', errorKey ? 'true' : 'false');
    }
    const first = form.querySelector<HTMLElement>('[aria-invalid="true"]');
    first?.focus();
  }

  function checkbox(
    label: string,
    checked: boolean,
    onChange: (value: boolean) => void,
    focusKey?: string,
  ): HTMLElement {
    const id = uniqueId('kd-ssh-pf');
    const input = el('input', {
      id,
      type: 'checkbox',
      ...(focusKey ? { 'data-focus-key': focusKey } : {}),
    });
    input.checked = checked;
    input.addEventListener('change', () => {
      onChange(input.checked);
      markDirty();
    });
    return el('div', { class: 'kd-ssh-check' }, input, el('label', { for: id }, label));
  }

  // Saved password and passphrase: empty keeps, text saves, "Clear" deletes.
  const secrets = {
    password: { value: '', clear: false },
    passphrase: { value: '', clear: false },
  };

  function secretField(kind: 'password' | 'passphrase'): HTMLElement {
    const saved = kind === 'password' ? draft.hasPassword : draft.hasPassphrase;
    const label = kind === 'password' ? t('fieldPassword') : t('fieldPassphrase');
    const hint = saved
      ? t(kind === 'password' ? 'secretKeptPassword' : 'secretKeptPassphrase')
      : t('secretNotSaved');
    const field = textField(`secret.${kind}`, label, '', {
      type: 'password',
      hint,
      autocomplete: 'new-password',
      onInput: (value) => {
        secrets[kind].value = value;
      },
    });
    if (saved) {
      const clear = checkbox(
        t(kind === 'password' ? 'secretClearPassword' : 'secretClearPassphrase'),
        false,
        (checked) => {
          secrets[kind].clear = checked;
          field.input.disabled = checked;
          if (checked) field.input.value = '';
        },
        `secret.${kind}.clear`,
      );
      field.row.append(clear);
    }
    return field.row;
  }

  function group(title: string, ...children: HTMLElement[]): HTMLElement {
    const fieldset = el('fieldset', { class: 'kd-ssh-group' }, el('legend', {}, title));
    fieldset.append(...children);
    return fieldset;
  }

  function jumpList(): HTMLElement {
    const wrap = el('div', { class: 'kd-ssh-list' });
    const list = el('ul', { class: 'kd-ssh-rows', 'aria-label': t('fieldJumpHosts') });
    const addButton = el(
      'button',
      { type: 'button', class: 'kd-ssh-button', 'data-focus-key': 'jumpAdd' },
      t('jumpAdd'),
    );
    const rebuild = (): void => {
      for (const key of [...errorSlots.keys()]) {
        if (key.startsWith('jump.')) errorSlots.delete(key);
      }
      list.replaceChildren();
      draft.jumpHosts.forEach((jump: JumpDraft, index) => {
        const n = index + 1;
        const hostField = textField(`jump.${index}.host`, t('jumpHost', { n }), jump.host, {
          onInput: (value) => (jump.host = value),
        });
        const portField = textField(`jump.${index}.port`, t('jumpPort', { n }), jump.port, {
          onInput: (value) => (jump.port = value),
        });
        const userField = textField(`jump.${index}.username`, t('jumpUser', { n }), jump.username, {
          onInput: (value) => (jump.username = value),
        });
        const remove = el(
          'button',
          {
            type: 'button',
            class: 'kd-ssh-button',
            'data-focus-key': `jump.${index}.remove`,
          },
          t('jumpRemove'),
        );
        remove.setAttribute('aria-label', t('jumpRemoveLabel', { n }));
        remove.addEventListener('click', () => {
          const hadFocus = list.contains(host.ownerDocument.activeElement);
          draft.jumpHosts.splice(index, 1);
          markDirty();
          rebuild();
          if (hadFocus) {
            const nextRow = list.children[Math.min(index, draft.jumpHosts.length - 1)] as
              HTMLElement | undefined;
            const target = nextRow?.querySelector<HTMLElement>('button') ?? addButton;
            target.focus();
          }
        });
        list.append(
          el('li', { class: 'kd-ssh-row' }, hostField.row, portField.row, userField.row, remove),
        );
      });
    };
    addButton.addEventListener('click', () => {
      draft.jumpHosts.push({ host: '', port: '22', username: '' });
      markDirty();
      rebuild();
      list.querySelector<HTMLInputElement>('li:last-child input')?.focus();
    });
    const jumpHostsError = el('div', { class: 'kd-ssh-error' });
    errorSlots.set('jumpHosts', { slot: jumpHostsError, input: null });
    rebuild();
    wrap.append(list, addButton, jumpHostsError);
    return wrap;
  }

  function forwardList(): HTMLElement {
    const wrap = el('div', { class: 'kd-ssh-list' });
    const list = el('ul', { class: 'kd-ssh-rows', 'aria-label': t('fieldForwards') });
    const rebuild = (): void => {
      list.replaceChildren();
      draft.forwards.forEach((spec, index) => {
        const text = describeForward(spec, t);
        const remove = el(
          'button',
          {
            type: 'button',
            class: 'kd-ssh-button',
            'data-focus-key': `forward.${index}.remove`,
          },
          t('forwardRemove'),
        );
        remove.setAttribute('aria-label', t('forwardRemoveLabel', { forward: text }));
        remove.addEventListener('click', () => {
          const hadFocus = list.contains(host.ownerDocument.activeElement);
          draft.forwards.splice(index, 1);
          markDirty();
          rebuild();
          if (hadFocus) {
            const nextRow = list.children[Math.min(index, draft.forwards.length - 1)] as
              HTMLElement | undefined;
            const target =
              nextRow?.querySelector<HTMLElement>('button') ??
              wrap.querySelector<HTMLElement>('select, input, button');
            target?.focus();
          }
        });
        list.append(el('li', { class: 'kd-ssh-row' }, el('span', {}, text), remove));
      });
    };
    rebuild();
    wrap.append(
      list,
      createForwardForm(t, (spec) => {
        draft.forwards.push(spec);
        markDirty();
        rebuild();
      }).element,
    );
    return wrap;
  }

  function identityField(): HTMLElement {
    const field = textField('identityFile', t('fieldIdentityFile'), draft.identityFile, {
      hint: t('hintIdentityFile'),
      onInput: (value) => (draft.identityFile = value),
    });
    const browse = el(
      'button',
      { type: 'button', class: 'kd-ssh-button', 'data-focus-key': 'identityFile.browse' },
      t('browse'),
    );
    browse.addEventListener('click', () => {
      api
        .invoke('dialog:openFiles', {})
        .then(({ paths }) => {
          const [path] = paths;
          if (!path || disposed) return;
          field.input.value = path;
          draft.identityFile = path;
          markDirty();
        })
        .catch(reportError);
    });
    field.row
      .querySelector('label')
      ?.after(el('div', { class: 'kd-ssh-inline' }, field.input, browse));
    return field.row;
  }

  function reportError(error: unknown): void {
    showFailure(t('saveFailed', { message: errorText(error) }));
  }

  function showFailure(text: string): void {
    message.textContent = text;
    message.className = 'kd-ssh-message kd-ssh-error';
  }

  /**
   * For a new session: a list of saved sessions (imported ones included) to
   * copy settings from, and a button that imports more from other apps.
   */
  function fillFromSaved(): HTMLElement {
    const id = uniqueId('kd-ssh-pf');
    const hintId = `${id}-hint`;
    const select = el('select', { id, 'aria-describedby': hintId });
    let profiles: SshProfile[] = [];
    const showProfiles = (list: readonly SshProfile[]): void => {
      profiles = [...list].sort((a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
      );
      select.replaceChildren(
        el('option', { value: '' }, t('fillFromNone')),
        ...profiles.map((profile) =>
          el(
            'option',
            { value: profile.id },
            `${profile.name} (${profile.username ? `${profile.username}@` : ''}${profile.host}:${profile.port})`,
          ),
        ),
      );
    };
    const refresh = (): void => {
      api
        .invoke('ssh:profiles:list')
        .then((list) => {
          if (!disposed) showProfiles(list);
        })
        .catch((error: unknown) => showFailure(t('profilesFailed', { message: errorText(error) })));
    };
    select.addEventListener('change', () => {
      const chosen = profiles.find((profile) => profile.id === select.value);
      select.value = '';
      if (!chosen) return;
      // Secrets are stored under the profile id, so they stay with the original.
      draft = {
        ...draftFromProfile(chosen),
        id: draft.id,
        name: t('copyName', { name: chosen.name }),
        hasPassword: false,
        hasPassphrase: false,
      };
      secrets.password = { value: '', clear: false };
      secrets.passphrase = { value: '', clear: false };
      markDirty();
      context.setTitle(draft.name);
      buildForm();
    });
    const importButton = el(
      'button',
      { type: 'button', class: 'kd-ssh-button' },
      t('importOtherApps'),
    );
    importButton.addEventListener('click', () => {
      context.services
        .runCommand(IMPORT_SESSIONS_COMMAND)
        .catch((error: unknown) => showFailure(errorText(error)));
    });
    offProfilesChanged = api.on('ssh:profilesChanged', refresh);
    refresh();
    return el(
      'div',
      { class: 'kd-ssh-field' },
      el('label', { for: id }, t('fillFrom')),
      el('div', { class: 'kd-ssh-inline' }, select, importButton),
      el('div', { id: hintId, class: 'kd-ssh-hint' }, t('hintFillFrom')),
    );
  }

  function removeFillRow(): void {
    offProfilesChanged?.();
    offProfilesChanged = null;
    fillRow?.remove();
    fillRow = null;
  }

  function buildForm(): void {
    const active = host.ownerDocument.activeElement;
    const focusKey =
      active instanceof HTMLElement && form.contains(active)
        ? active.dataset['focusKey']
        : undefined;
    errorSlots.clear();
    form.replaceChildren();
    const text = (key: keyof ProfileDraft & string, label: string, hint?: string) =>
      textField(key, label, String(draft[key]), {
        ...(hint ? { hint } : {}),
        onInput: (value) => {
          (draft[key] as string) = value;
          if (key === 'name') context.setTitle(value.trim() || t('profileNew'));
        },
      }).row;

    const save = el(
      'button',
      { type: 'submit', class: 'kd-ssh-button kd-ssh-primary', 'data-focus-key': 'save' },
      t('save'),
    );
    const useAgent = checkbox(
      t('fieldUseAgent'),
      draft.useAgent,
      (value) => (draft.useAgent = value),
      'useAgent',
    );
    form.append(
      group(
        t('groupGeneral'),
        text('name', t('fieldName')),
        text('folder', t('fieldFolder'), t('hintFolder')),
      ),
      group(
        t('groupConnection'),
        text('host', t('fieldHost')),
        text('port', t('fieldPort')),
        text('username', t('fieldUsername')),
        text('keepAliveInterval', t('fieldKeepAlive'), t('hintKeepAlive')),
      ),
      group(
        t('groupAuth'),
        identityField(),
        useAgent,
        secretField('password'),
        secretField('passphrase'),
      ),
      group(
        t('groupRoute'),
        jumpList(),
        text('proxyCommand', t('fieldProxyCommand'), t('hintProxyCommand')),
      ),
      group(t('groupForwards'), forwardList()),
      el('div', { class: 'kd-ssh-panel-buttons' }, save),
      message,
    );
    if (focusKey) {
      const byKey = (key: string): HTMLElement | null =>
        [...form.querySelectorAll<HTMLElement>('[data-focus-key]')].find(
          (node) => node.dataset['focusKey'] === key,
        ) ?? null;
      const fallbackKey = focusKey.endsWith('.clear') ? focusKey.slice(0, -'.clear'.length) : null;
      (byKey(focusKey) ?? (fallbackKey ? byKey(fallbackKey) : null) ?? save).focus();
    }
  }

  async function saveProfile(): Promise<boolean> {
    if (saving) return false;
    const result = validateProfileDraft(draft);
    if (!result.ok) {
      showErrors(result.errors);
      message.textContent = t('fixErrors');
      message.className = 'kd-ssh-message kd-ssh-error';
      return false;
    }
    showErrors({});
    saving = true;
    try {
      const saved: SshProfile = await api.invoke('ssh:profiles:save', {
        profile: result.profile,
        password: secretChange(secrets.password.value, secrets.password.clear),
        passphrase: secretChange(secrets.passphrase.value, secrets.passphrase.clear),
      });
      if (disposed) return true;
      state.profileId = saved.id;
      context.stateChanged();
      // The session exists now. Filling would overwrite it.
      removeFillRow();
      draft = draftFromProfile(saved);
      secrets.password = { value: '', clear: false };
      secrets.passphrase = { value: '', clear: false };
      dirty = false;
      context.setDirty(false);
      context.setTitle(saved.name);
      buildForm();
      message.textContent = t('saved');
      message.className = 'kd-ssh-message';
      return true;
    } catch (error) {
      reportError(error);
      return false;
    } finally {
      saving = false;
    }
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    saveProfile().catch(reportError);
  });

  async function load(): Promise<void> {
    let missing = false;
    if (state.profileId) {
      const profiles = await api.invoke('ssh:profiles:list');
      const found = profiles.find((profile) => profile.id === state.profileId);
      if (found) draft = draftFromProfile(found);
      else missing = true;
    }
    if (disposed) return;
    if (missing) draft = emptyDraft(crypto.randomUUID());
    context.setTitle(draft.name || t('profileNew'));
    const editing = Boolean(state.profileId) && !missing;
    if (!editing) fillRow = fillFromSaved();
    root.replaceChildren(
      el('h1', { class: 'kd-ssh-heading' }, editing ? t('profileEdit') : t('profileNew')),
      ...(fillRow ? [fillRow] : []),
      form,
    );
    buildForm();
    if (missing) {
      message.textContent = t('profileMissing');
      message.className = 'kd-ssh-message kd-ssh-error';
    }
  }
  load().catch((error: unknown) => {
    if (disposed) return;
    root.replaceChildren(
      el(
        'p',
        { class: 'kd-ssh-error', role: 'alert' },
        t('loadFailed', { message: errorText(error) }),
      ),
    );
  });

  return {
    serialize: () => profileTabStateSchema.parse(state),
    dispose() {
      disposed = true;
      removeFillRow();
      root.remove();
    },
    isDirty: () => dirty,
    save: saveProfile,
    focus: () => form.querySelector<HTMLElement>('input')?.focus(),
  };
}

export const profileTabKind: TabKind<ProfileTabState> = {
  id: PROFILE_KIND_ID,
  titleKey: 'ssh:profileTabTitle',
  stateSchema: profileTabStateSchema,
  create: (init) => profileTabStateSchema.parse(init ?? {}),
  restore: (saved) => profileTabStateSchema.parse(saved),
  render: (host, state, context) => mountProfileEditor(host, state, context),
};
