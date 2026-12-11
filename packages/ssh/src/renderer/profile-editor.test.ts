// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  sshProfileSchema,
  unavailableWorkbenchServices,
  type BoafodeskApi,
  type InvokeChannel,
  type SshProfile,
  type TabContext,
} from '@boafodesk/contracts';
import { mountProfileEditor } from './profile-editor';
import { profileTabStateSchema } from './tab-state';

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function setup(profiles: SshProfile[] = [], profileId?: string) {
  const calls: { channel: string; request: unknown }[] = [];
  const commands: string[] = [];
  const titles: string[] = [];
  const host = document.createElement('div');
  document.body.append(host);
  const api = {
    invoke: vi.fn(async (channel: InvokeChannel, request?: unknown) => {
      calls.push({ channel, request });
      if (channel === 'ssh:profiles:list') return profiles;
      if (channel === 'ssh:profiles:save') {
        const req = request as { profile: SshProfile };
        return req.profile;
      }
      return undefined;
    }),
    on: vi.fn(() => () => undefined),
  } as unknown as BoafodeskApi;
  const context: TabContext = {
    tabId: 'pe-1',
    setTitle: (title) => {
      titles.push(title);
    },
    setDirty: () => undefined,
    symbolsChanged: () => undefined,
    stateChanged: () => undefined,
    services: unavailableWorkbenchServices({
      translate: (key) => key,
      runCommand: (id) => {
        commands.push(id);
        return Promise.resolve();
      },
    }),
    t: (key) => key.replace(/^ssh:/, ''),
  };
  const instance = mountProfileEditor(
    host,
    profileTabStateSchema.parse(profileId ? { profileId } : {}),
    context,
    api,
  );
  return { host, calls, commands, titles, instance, api };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('mountProfileEditor', () => {
  it('links .kd-ssh-hint via unique id in input aria-describedby alongside errorId', async () => {
    const { host } = setup();
    await flush();

    const hints = [...host.querySelectorAll<HTMLElement>('form .kd-ssh-hint')];
    expect(hints.length).toBeGreaterThan(0);
    const ids = new Set<string>();
    for (const hint of hints) {
      expect(hint.id).toBeTruthy();
      expect(ids.has(hint.id)).toBe(false);
      ids.add(hint.id);
      const input = hint.parentElement?.querySelector('input');
      const error = hint.parentElement?.querySelector('.kd-ssh-error');
      const describedBy = input?.getAttribute('aria-describedby')?.split(/\s+/) ?? [];
      expect(describedBy).toContain(hint.id);
      expect(describedBy).toContain(error?.id);
    }
  });

  it('keeps jump-host field aria-invalid intact when jumpHosts group has no error', async () => {
    const { host } = setup();
    await flush();

    const addJump = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'jumpAdd',
    );
    addJump?.click();
    const jumpHostInput = host.querySelector<HTMLInputElement>('[data-focus-key="jump.0.host"]');
    const nameInput = host.querySelector<HTMLInputElement>('[data-focus-key="name"]');
    const hostInput = host.querySelector<HTMLInputElement>('[data-focus-key="host"]');
    if (!jumpHostInput || !nameInput || !hostInput) throw new Error('missing inputs');

    nameInput.value = 'Prod';
    nameInput.dispatchEvent(new Event('input'));
    hostInput.value = 'prod.example.com';
    hostInput.dispatchEvent(new Event('input'));
    // Leave jump.0.host empty to trigger errHostRequired on jump.0.host while jumpHosts group error is empty.
    host.querySelector('form')?.requestSubmit();
    await flush();

    expect(jumpHostInput.getAttribute('aria-invalid')).toBe('true');
  });

  it('preserves focus across saveProfile() -> buildForm()', async () => {
    const { host } = setup();
    await flush();

    const nameInput = host.querySelector<HTMLInputElement>('[data-focus-key="name"]');
    const hostInput = host.querySelector<HTMLInputElement>('[data-focus-key="host"]');
    const saveButton = host.querySelector<HTMLButtonElement>('[data-focus-key="save"]');
    if (!nameInput || !hostInput || !saveButton) throw new Error('missing form controls');

    nameInput.value = 'Web';
    nameInput.dispatchEvent(new Event('input'));
    hostInput.value = 'web.example.com';
    hostInput.dispatchEvent(new Event('input'));

    saveButton.focus();
    expect(document.activeElement).toBe(saveButton);
    host.querySelector('form')?.requestSubmit();
    await flush();

    const newSaveButton = host.querySelector<HTMLButtonElement>('[data-focus-key="save"]');
    expect(newSaveButton).not.toBe(saveButton);
    expect(document.activeElement).toBe(newSaveButton);
  });

  it('preserves focus when removing jump hosts and forwards', async () => {
    const existing = sshProfileSchema.parse({
      id: 'p1',
      name: 'Existing',
      host: 'h.example.com',
      jumpHosts: [
        { host: 'j1', port: 22 },
        { host: 'j2', port: 22 },
      ],
      forwards: [
        { type: 'local', bindHost: '127.0.0.1', bindPort: 8080, destHost: 'db', destPort: 5432 },
      ],
    });
    const { host } = setup([existing], 'p1');
    await flush();

    const jumpRemove0 = host.querySelector<HTMLButtonElement>('[data-focus-key="jump.0.remove"]');
    jumpRemove0?.focus();
    jumpRemove0?.click();
    const remainingJumpRemove = host.querySelector<HTMLButtonElement>(
      '[data-focus-key="jump.0.remove"]',
    );
    expect(document.activeElement).toBe(remainingJumpRemove);

    remainingJumpRemove?.click();
    const addJump = host.querySelector<HTMLButtonElement>('[data-focus-key="jumpAdd"]');
    expect(document.activeElement).toBe(addJump);

    const fwdRemove0 = host.querySelector<HTMLButtonElement>('[data-focus-key="forward.0.remove"]');
    fwdRemove0?.focus();
    fwdRemove0?.click();
    const fwdSelect = host.querySelector<HTMLElement>('.kd-ssh-forward-form select');
    expect(document.activeElement).toBe(fwdSelect);
  });

  it('fills a new session from a saved one, without its secrets', async () => {
    const saved = sshProfileSchema.parse({
      id: 'imported',
      name: 'Imported',
      folder: 'from/app',
      host: 'imported.example.com',
      port: 2222,
      username: 'deploy',
      hasPassword: true,
    });
    const { host, calls, titles } = setup([saved]);
    await flush();

    const select = host.querySelector<HTMLSelectElement>('.kd-ssh-editor > .kd-ssh-field select')!;
    expect([...select.options].map((option) => option.value)).toEqual(['', 'imported']);
    expect(document.getElementById(select.getAttribute('aria-describedby')!)?.textContent).toBe(
      'hintFillFrom',
    );
    select.value = 'imported';
    select.dispatchEvent(new Event('change'));
    expect(select.value).toBe('');
    expect(titles.at(-1)).toBe('copyName');

    host.querySelector('form')?.requestSubmit();
    await flush();
    const request = calls.find((call) => call.channel === 'ssh:profiles:save')?.request as {
      profile: SshProfile;
    };
    expect(request.profile).toMatchObject({
      host: 'imported.example.com',
      port: 2222,
      username: 'deploy',
      folder: 'from/app',
    });
    expect(request.profile.id).not.toBe('imported');
    expect(host.querySelector('.kd-ssh-editor > .kd-ssh-field')).toBeNull();
  });

  it('runs the import from other apps', async () => {
    const { host, commands } = setup();
    await flush();
    [...host.querySelectorAll<HTMLButtonElement>('button')]
      .find((b) => b.textContent === 'importOtherApps')
      ?.click();
    expect(commands).toEqual(['vault.importSessions']);
  });

  it('does not offer filling when editing a saved session', async () => {
    const existing = sshProfileSchema.parse({ id: 'p1', name: 'One', host: 'one.example.com' });
    const { host } = setup([existing], 'p1');
    await flush();
    expect(host.querySelector('.kd-ssh-editor > .kd-ssh-field')).toBeNull();
  });
});
