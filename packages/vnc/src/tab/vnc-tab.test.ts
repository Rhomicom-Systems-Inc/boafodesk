// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  parseAddress,
  unavailableWorkbenchServices,
  type ResolvedLink,
  type SavedSessionRef,
  VNC_CLIPBOARD_MAX,
  type ConnectSshWithoutShell,
  type PortPayload,
  type TabContext,
  type TabInstance,
  type VncProfile,
} from '@boafodesk/contracts';
import type { RfbChannel } from '@novnc/novnc';
import { FakeApi, FakePort, flush, translate } from './fake-api';
import { newVncTabCommand } from './commands';
import type { VncTabState } from './tab-state';
import { createVncTabKind, type RfbLike } from './vnc-tab';

class FakeRfb extends EventTarget implements RfbLike {
  static instances: FakeRfb[] = [];
  viewOnly = false;
  showDotCursor = false;
  scaleViewport = false;
  resizeSession = true;
  disconnected = false;
  readonly pasted: string[] = [];
  ctrlAltDels = 0;
  readonly canvas: HTMLCanvasElement;
  constructor(
    readonly target: HTMLElement,
    readonly channel: RfbChannel,
    readonly options?: object,
  ) {
    super();
    this.canvas = document.createElement('canvas');
    target.append(this.canvas);
    FakeRfb.instances.push(this);
  }
  disconnect(): void {
    this.disconnected = true;
  }
  sendCtrlAltDel(): void {
    this.ctrlAltDels += 1;
  }
  clipboardPasteFrom(text: string): void {
    this.pasted.push(text);
  }
  focus(): void {
    // Nothing to focus in the fake.
  }
  serverClipboard(text: string): void {
    this.dispatchEvent(new CustomEvent('clipboard', { detail: { text } }));
  }
}

function link(
  text: string,
  session: SavedSessionRef | null,
  tunnel: SavedSessionRef | null = null,
): ResolvedLink {
  const parsed = parseAddress(text);
  if (!parsed.ok) throw new Error(parsed.error);
  return { ...parsed, text, session, tunnel };
}

const sshProfile = { id: 's1', name: 'Jump', host: 'jump.example.com' };

interface Fixture {
  api: FakeApi;
  host: HTMLElement;
  titles: string[];
  sshCalls: Parameters<ConnectSshWithoutShell>[0][];
  clipboard: { text: string; written: string[] };
  sendPort(sessionId: string, port?: FakePort): FakePort;
  emitActiveTab(tabId: string): void;
  render(state: Partial<VncTabState>): TabInstance<VncTabState>;
  /** Renders a new tab from a create() init, as openTab does. */
  open(init: unknown): TabInstance<VncTabState>;
  stateChanges: number;
}

function setup(options: { profiles?: VncProfile[]; ssh?: ConnectSshWithoutShell } = {}): Fixture {
  FakeRfb.instances = [];
  const api = new FakeApi();
  api.handle('vnc:profiles:list', () => options.profiles ?? []);
  api.handle('ssh:profiles:list', () => [sshProfile] as never);
  api.handle('vnc:connect', () => ({ sessionId: 'v1', title: 'Desk' }));
  api.handle('dialog:message', () => ({ response: 0 }));
  const host = document.createElement('div');
  document.body.append(host);
  const listeners = new Set<(payload: PortPayload<'vnc:port'>, port: MessagePort) => void>();
  const activeTabListeners = new Set<(active: { tabId: string } | null) => void>();
  const fixture: Fixture = {
    api,
    host,
    titles: [],
    sshCalls: [],
    clipboard: { text: '', written: [] },
    stateChanges: 0,
    sendPort(sessionId, port = new FakePort()) {
      for (const listener of listeners) listener({ sessionId }, port.asPort());
      return port;
    },
    emitActiveTab(tabId) {
      for (const listener of activeTabListeners) listener({ tabId });
    },
    render(state) {
      return mount((kind) => kind.restore(state));
    },
    open(init) {
      return mount((kind) => kind.create(init as Partial<VncTabState>));
    },
  };
  function mount(
    make: (kind: ReturnType<typeof createVncTabKind>) => VncTabState,
  ): TabInstance<VncTabState> {
    const context: TabContext = {
      tabId: 't1',
      setTitle: (title) => fixture.titles.push(title),
      setDirty: () => undefined,
      symbolsChanged: () => undefined,
      stateChanged: () => (fixture.stateChanges += 1),
      services: unavailableWorkbenchServices({
        onActiveTabChange: (listener) => {
          activeTabListeners.add(listener as (active: { tabId: string } | null) => void);
          return () =>
            activeTabListeners.delete(listener as (active: { tabId: string } | null) => void);
        },
      }),
      t: translate,
    };
    const ssh: ConnectSshWithoutShell =
      options.ssh ??
      ((request) => {
        fixture.sshCalls.push(request);
        return Promise.resolve({ connectionId: 'ssh1', title: 'Jump' });
      });
    const kind = createVncTabKind({
      connectSsh: ssh,
      api: () => api,
      loadRfb: () => Promise.resolve(FakeRfb),
      listenPorts: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      readClipboard: (_id) => Promise.resolve(fixture.clipboard.text),
      writeClipboard: (_id, text) => {
        fixture.clipboard.written.push(text);
        return Promise.resolve();
      },
    });
    return kind.render(host, make(kind), context);
  }
  return fixture;
}

const buttonNamed = (root: ParentNode, name: string): HTMLButtonElement => {
  const found = [...root.querySelectorAll('button')].find(
    (item) => item.textContent === name || item.getAttribute('aria-label')?.startsWith(name),
  );
  if (!found) throw new Error(`No button ${name}`);
  return found;
};

const inputByLabel = (root: ParentNode, label: string): HTMLInputElement | HTMLSelectElement => {
  const node = [...root.querySelectorAll('label')].find((item) => item.textContent === label);
  const control = document.getElementById(node?.getAttribute('for') ?? '');
  if (!(control instanceof HTMLInputElement || control instanceof HTMLSelectElement)) {
    throw new Error(`No field ${label}`);
  }
  return control;
};

const fill = (root: ParentNode, label: string, value: string): void => {
  const control = inputByLabel(root, label);
  control.value = value;
};

const quickConnect = async (host: HTMLElement, route = 'direct'): Promise<void> => {
  fill(host, 'host', '10.0.0.5');
  fill(host, 'port', '5901');
  fill(host, 'route', route);
  host.querySelector('.kd-vnc-form')!.dispatchEvent(new Event('submit', { cancelable: true }));
  await flush();
};

/** Brings a tab to a connected session with a port and a ready status. */
async function connected(fixture: Fixture): Promise<{ port: FakePort; rfb: FakeRfb }> {
  fixture.render({});
  await flush();
  await quickConnect(fixture.host);
  const port = fixture.sendPort('v1');
  await flush();
  fixture.api.emit('vnc:status', { sessionId: 'v1', state: 'ready', desktopName: 'Desk' });
  return { port, rfb: FakeRfb.instances.at(-1)! };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('connect form', () => {
  it('lists saved connections and connects to one by id', async () => {
    const profile: VncProfile = {
      id: 'p1',
      name: 'Office',
      folder: '',
      host: 'office',
      port: 5900,
      route: { kind: 'ssh', sshProfileId: 's1' },
      hasPassword: true,
    };
    const fixture = setup({ profiles: [profile] });
    fixture.render({});
    await flush();
    expect(fixture.host.textContent).toContain('Office');
    buttonNamed(fixture.host, 'connectTo').click();
    await flush();
    expect(fixture.sshCalls[0]?.target).toEqual({ profileId: 's1' });
    expect(fixture.api.requests('vnc:connect')[0]).toEqual({
      target: { profileId: 'p1' },
      tunnel: { sshConnectionId: 'ssh1' },
    });
    // A route through SSH does not show the direct warning.
    expect(fixture.api.requests('dialog:message')).toEqual([]);
  });

  it('shows an error and does not connect for a bad host or port', async () => {
    const fixture = setup();
    fixture.render({});
    await flush();
    fill(fixture.host, 'host', 'two words');
    fixture.host.querySelector('.kd-vnc-form')!.dispatchEvent(new Event('submit'));
    expect(fixture.host.querySelector('.kd-vnc-error')!.textContent).toBe('error.host');
    fill(fixture.host, 'host', 'pc');
    fill(fixture.host, 'port', '70000');
    fixture.host.querySelector('.kd-vnc-form')!.dispatchEvent(new Event('submit'));
    expect(fixture.host.querySelector('.kd-vnc-error')!.textContent).toBe('error.port');
    await flush();
    expect(fixture.api.requests('vnc:connect')).toEqual([]);
  });

  it('prefills the form from a target given by the scanner', async () => {
    const fixture = setup();
    fixture.render({ target: { host: '192.168.1.9', port: 5901, route: { kind: 'direct' } } });
    await flush();
    expect(inputByLabel(fixture.host, 'host').value).toBe('192.168.1.9');
    expect(inputByLabel(fixture.host, 'port').value).toBe('5901');
  });

  it('connects at once for an address that matched a saved connection', async () => {
    const fixture = setup({
      profiles: [
        {
          id: 'p1',
          name: 'Office',
          folder: '',
          host: 'office',
          port: 5900,
          route: { kind: 'ssh', sshProfileId: 's1' },
          hasPassword: true,
        },
      ],
    });
    const tab = fixture.open({ link: link('vnc://office', { id: 'p1', name: 'Office' }) });
    await flush();
    expect(fixture.api.requests('vnc:connect')[0]).toMatchObject({ target: { profileId: 'p1' } });
    expect(tab.serialize().connect).toBeUndefined();
  });

  it('fills the form for any other address and sends nothing', async () => {
    const fixture = setup();
    fixture.open({ link: link('vnc://10.0.0.9:5901', null, { id: 's1', name: 'Jump' }) });
    await flush();
    expect(inputByLabel(fixture.host, 'host').value).toBe('10.0.0.9');
    expect(inputByLabel(fixture.host, 'port').value).toBe('5901');
    expect(fixture.host.querySelector<HTMLSelectElement>('select')!.value).toBe('ssh:s1');
    expect(fixture.api.requests('vnc:connect')).toEqual([]);
    expect(fixture.sshCalls).toEqual([]);
  });

  it('saves a profile with a password and keeps the password out of the profile', async () => {
    const fixture = setup();
    fixture.api.handle('vnc:profiles:save', ({ profile }) => profile as VncProfile);
    fixture.render({});
    await flush();
    fill(fixture.host, 'name', 'Office');
    fill(fixture.host, 'host', 'office');
    fill(fixture.host, 'password', 'hunter2');
    buttonNamed(fixture.host, 'saveConnection').click();
    await flush();
    const [request] = fixture.api.requests('vnc:profiles:save');
    expect(request?.password).toBe('hunter2');
    expect(JSON.stringify(request?.profile)).not.toContain('hunter2');
    expect(request?.profile).toMatchObject({ name: 'Office', host: 'office', port: 5900 });
    expect((inputByLabel(fixture.host, 'password') as HTMLInputElement).value).toBe('');
  });

  it('keeps the saved password when the field is empty and removes it on request', async () => {
    const profile: VncProfile = {
      id: 'p1',
      name: 'Office',
      folder: '',
      host: 'office',
      port: 5900,
      route: { kind: 'direct' },
      hasPassword: true,
    };
    const fixture = setup({ profiles: [profile] });
    fixture.api.handle('vnc:profiles:save', ({ profile: saved }) => saved as VncProfile);
    fixture.render({});
    await flush();
    buttonNamed(fixture.host, 'editProfile').click();
    buttonNamed(fixture.host, 'saveConnection').click();
    await flush();
    expect('password' in fixture.api.requests('vnc:profiles:save')[0]!).toBe(false);
    buttonNamed(fixture.host, 'editProfile').click();
    buttonNamed(fixture.host, 'clearPassword').click();
    buttonNamed(fixture.host, 'saveConnection').click();
    await flush();
    expect(fixture.api.requests('vnc:profiles:save')[1]?.password).toBeNull();
  });

  it('deletes a profile after confirmation and reloads on vnc:profilesChanged', async () => {
    const profile: VncProfile = {
      id: 'p1',
      name: 'Office',
      folder: '',
      host: 'office',
      port: 5900,
      route: { kind: 'direct' },
      hasPassword: false,
    };
    const fixture = setup({ profiles: [profile] });
    fixture.render({});
    await flush();
    buttonNamed(fixture.host, 'deleteProfile').click();
    await flush();
    expect(fixture.api.requests('vnc:profiles:delete')).toEqual([{ profileId: 'p1' }]);
    const before = fixture.api.requests('vnc:profiles:list').length;
    fixture.api.emit('vnc:profilesChanged', {});
    await flush();
    expect(fixture.api.requests('vnc:profiles:list').length).toBe(before + 1);
  });
});

describe('direct warning', () => {
  it('asks every time before a direct connection and stops when the user cancels', async () => {
    const fixture = setup();
    fixture.api.handle('dialog:message', () => ({ response: 1 }));
    fixture.render({});
    await flush();
    await quickConnect(fixture.host);
    const [dialog] = fixture.api.requests('dialog:message');
    expect(dialog?.message).toBe('directWarning');
    expect(dialog?.type).toBe('warning');
    expect(dialog?.defaultId).toBe(1);
    expect(fixture.api.requests('vnc:connect')).toEqual([]);
    expect(fixture.host.querySelector('.kd-vnc-form')).not.toBeNull();
  });

  it('connects without a tunnel after the user confirms', async () => {
    const fixture = setup();
    fixture.render({});
    await flush();
    await quickConnect(fixture.host);
    expect(fixture.api.requests('vnc:connect')[0]).toEqual({
      target: { host: '10.0.0.5', port: 5901, route: { kind: 'direct' } },
    });
    expect(fixture.sshCalls).toEqual([]);
    expect(fixture.titles.at(-1)).toBe('Desk');
  });

  it('asks again on reconnect', async () => {
    const fixture = setup();
    const { api } = fixture;
    await connected(fixture);
    api.emit('vnc:status', { sessionId: 'v1', state: 'closed', reason: 'lost' });
    expect(fixture.host.textContent).toContain('closeReason.lost');
    buttonNamed(fixture.host, 'reconnect').click();
    await flush();
    expect(api.requests('dialog:message')).toHaveLength(2);
    expect(api.requests('vnc:connect')).toHaveLength(2);
  });
});

describe('SSH route', () => {
  it('opens the SSH connection first and passes it as the tunnel', async () => {
    const fixture = setup();
    fixture.render({});
    await flush();
    await quickConnect(fixture.host, 'ssh:s1');
    expect(fixture.sshCalls).toHaveLength(1);
    expect(fixture.sshCalls[0]?.target).toEqual({ profileId: 's1' });
    expect(fixture.api.requests('vnc:connect')[0]).toEqual({
      target: { host: '10.0.0.5', port: 5901, route: { kind: 'ssh', sshProfileId: 's1' } },
      tunnel: { sshConnectionId: 'ssh1' },
    });
  });

  it('closes the SSH connection when vnc:connect fails', async () => {
    const fixture = setup();
    fixture.api.handle('vnc:connect', () => {
      throw new Error('Too many sessions');
    });
    fixture.render({});
    await flush();
    await quickConnect(fixture.host, 'ssh:s1');
    expect(fixture.api.requests('ssh:disconnect')).toEqual([{ connectionId: 'ssh1' }]);
    expect(fixture.host.querySelector('.kd-vnc-error')!.textContent).toBe('Too many sessions');
  });

  it('returns to the form when the SSH connection fails', async () => {
    const fixture = setup({ ssh: () => Promise.reject(new Error('Host key refused')) });
    fixture.render({});
    await flush();
    await quickConnect(fixture.host, 'ssh:s1');
    expect(fixture.api.requests('vnc:connect')).toEqual([]);
    expect(fixture.host.querySelector('.kd-vnc-error')!.textContent).toBe('Host key refused');
  });
});

describe('restore and move', () => {
  it('shows a placeholder with Reconnect when the session is gone and does not connect', async () => {
    const fixture = setup();
    fixture.api.handle('vnc:attach', () => null);
    fixture.render({
      target: { host: '10.0.0.5', port: 5900, route: { kind: 'direct' } },
      sessionId: 'old',
    });
    await flush();
    expect(fixture.api.requests('vnc:attach')).toEqual([{ sessionId: 'old' }]);
    expect(fixture.host.querySelector('.kd-vnc-placeholder')!.textContent).toContain('sessionGone');
    expect(fixture.api.requests('vnc:connect')).toEqual([]);
    buttonNamed(fixture.host, 'reconnect').click();
    await flush();
    expect(fixture.api.requests('dialog:message')).toHaveLength(1);
    expect(fixture.api.requests('vnc:connect')).toHaveLength(1);
  });

  it('forgets the session id once it is gone', async () => {
    const fixture = setup();
    fixture.api.handle('vnc:attach', () => null);
    const tab = fixture.render({ sessionId: 'old' });
    await flush();
    expect(tab.serialize().sessionId).toBeUndefined();
  });

  it('attaches to a live session, applies its options and waits for the port', async () => {
    const fixture = setup();
    fixture.api.handle('vnc:attach', () => ({
      state: 'ready' as const,
      options: { viewOnly: false, clipboardToServer: true },
      pendingPrompt: null,
    }));
    const tab = fixture.render({ sessionId: 'v1' });
    await flush();
    expect(tab.serialize().sessionId).toBe('v1');
    expect(buttonNamed(fixture.host, 'controlToggle').getAttribute('aria-pressed')).toBe('true');
    expect(buttonNamed(fixture.host, 'sendClipboard').getAttribute('aria-pressed')).toBe('true');
    fixture.sendPort('v1');
    await flush();
    expect(FakeRfb.instances).toHaveLength(1);
    expect(FakeRfb.instances[0]?.viewOnly).toBe(false);
  });

  it('shows the pending password prompt of an attached session', async () => {
    const fixture = setup();
    fixture.api.handle('vnc:attach', () => ({
      state: 'authenticating' as const,
      options: { viewOnly: true, clipboardToServer: false },
      pendingPrompt: {
        promptId: 'q1',
        prompt: { kind: 'password' as const, server: 'h:5900', retry: false, canSave: false },
      },
    }));
    fixture.render({ sessionId: 'v1' });
    await flush();
    expect(fixture.host.querySelector('.kd-vnc-prompt')).not.toBeNull();
  });

  it('keeps no password in the state and does not end the session on dispose', async () => {
    const fixture = setup();
    const tab = fixture.render({});
    await flush();
    await quickConnect(fixture.host);
    expect(JSON.stringify(tab.serialize())).not.toMatch(/password/i);
    tab.dispose();
    expect(fixture.api.requests('vnc:disconnect')).toEqual([]);
  });
});

describe('session', () => {
  it('starts noVNC over the port, view only, shared, without credentials', async () => {
    const fixture = setup();
    const { port, rfb } = await connected(fixture);
    expect(FakeRfb.instances).toHaveLength(1);
    expect(rfb.options).toEqual({ shared: true });
    expect(rfb.viewOnly).toBe(true);
    expect(rfb.scaleViewport).toBe(true);
    expect(rfb.resizeSession).toBe(false);
    expect(rfb.target.classList.contains('kd-vnc-screen')).toBe(true);
    expect(rfb.channel.readyState).toBe(1);
    expect(port.onmessage).not.toBeNull();
    expect(fixture.host.querySelector('.kd-vnc-status')!.textContent).toBe(
      'connectedTo {"name":"Desk"}',
    );
  });

  it('opens the channel only after noVNC has attached its handlers', async () => {
    const fixture = setup();
    fixture.render({});
    await flush();
    await quickConnect(fixture.host);
    const port = fixture.sendPort('v1');
    // The channel is created, but the port is not read until a microtask later.
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    const rfb = FakeRfb.instances[0];
    if (rfb) expect(rfb.channel.readyState).toBeLessThanOrEqual(1);
    await flush();
    expect(FakeRfb.instances[0]?.channel.readyState).toBe(1);
    expect(port.onmessage).not.toBeNull();
  });

  it('ignores the ports of other sessions', async () => {
    const fixture = setup();
    fixture.render({});
    await flush();
    await quickConnect(fixture.host);
    const other = fixture.sendPort('someone-else');
    await flush();
    expect(FakeRfb.instances).toHaveLength(0);
    expect(other.closed).toBe(false);
  });

  it('keeps a port that arrives before vnc:connect returns', async () => {
    const fixture = setup();
    fixture.api.handle('vnc:connect', async () => {
      fixture.sendPort('v1');
      fixture.api.emit('vnc:status', { sessionId: 'v1', state: 'authenticating' });
      await Promise.resolve();
      return { sessionId: 'v1', title: 'Desk' };
    });
    fixture.render({});
    await flush();
    await quickConnect(fixture.host);
    expect(FakeRfb.instances).toHaveLength(1);
    expect(fixture.host.querySelector('.kd-vnc-status')!.textContent).toBe('state.authenticating');
  });

  it('closes the old noVNC client first when a newer port arrives', async () => {
    const fixture = setup();
    const { rfb } = await connected(fixture);
    const second = fixture.sendPort('v1');
    expect(rfb.disconnected).toBe(true);
    await flush();
    expect(FakeRfb.instances).toHaveLength(2);
    expect(FakeRfb.instances[1]?.channel.readyState).toBe(1);
    expect(second.closed).toBe(false);
  });

  it('closes noVNC and shows the reason and Reconnect when the session ends', async () => {
    const fixture = setup();
    const { rfb } = await connected(fixture);
    fixture.api.emit('vnc:status', {
      sessionId: 'v1',
      state: 'error',
      reason: 'auth-failed',
      message: 'Refused',
    });
    expect(rfb.disconnected).toBe(true);
    const text = fixture.host.querySelector('.kd-vnc-placeholder')!.textContent;
    expect(text).toContain('closeReason.auth-failed');
    expect(text).toContain('Refused');
    expect(buttonNamed(fixture.host, 'reconnect').disabled).toBe(false);
  });

  it('shows the password prompt and answers it', async () => {
    const fixture = setup();
    fixture.render({});
    await flush();
    await quickConnect(fixture.host);
    fixture.api.emit('vnc:prompt', {
      sessionId: 'v1',
      promptId: 'q1',
      prompt: { kind: 'password', server: 'h:5900', retry: true, canSave: true },
    });
    const prompt = fixture.host.querySelector('.kd-vnc-prompt')!;
    expect(prompt.textContent).toContain('promptRetry');
    const input = prompt.querySelector<HTMLInputElement>('input[type=password]')!;
    expect(input.getAttribute('autocomplete')).toBe('off');
    input.value = 'hunter2';
    prompt.querySelector<HTMLInputElement>('input[type=checkbox]')!.checked = true;
    prompt.dispatchEvent(new Event('submit', { cancelable: true }));
    await flush();
    expect(fixture.api.requests('vnc:answer')).toEqual([
      {
        sessionId: 'v1',
        promptId: 'q1',
        answer: { kind: 'secret', value: 'hunter2', save: true },
      },
    ]);
    expect(fixture.host.querySelector('.kd-vnc-prompt')).toBeNull();
  });

  it('offers no save checkbox without canSave and cancels with Escape', async () => {
    const fixture = setup();
    fixture.render({});
    await flush();
    await quickConnect(fixture.host);
    fixture.api.emit('vnc:prompt', {
      sessionId: 'v1',
      promptId: 'q1',
      prompt: { kind: 'password', server: 'h:5900', retry: false, canSave: false },
    });
    const prompt = fixture.host.querySelector('.kd-vnc-prompt')!;
    expect(prompt.querySelector('input[type=checkbox]')).toBeNull();
    prompt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flush();
    expect(fixture.api.requests('vnc:answer')[0]?.answer).toEqual({ kind: 'cancel' });
  });

  it('ends the session on Disconnect and on close, but not on dispose', async () => {
    const fixture = setup();
    await connected(fixture);
    buttonNamed(fixture.host, 'disconnect').click();
    await flush();
    expect(fixture.api.requests('vnc:disconnect')).toEqual([{ sessionId: 'v1' }]);
    expect(fixture.host.querySelector('.kd-vnc-placeholder')).not.toBeNull();

    const second = setup();
    const tab = second.render({});
    await flush();
    await quickConnect(second.host);
    await tab.close?.();
    expect(second.api.requests('vnc:disconnect')).toEqual([{ sessionId: 'v1' }]);
  });

  it('removes every listener and closes the client on dispose', async () => {
    const fixture = setup();
    const tab = fixture.render({});
    await flush();
    await quickConnect(fixture.host);
    fixture.sendPort('v1');
    await flush();
    const rfb = FakeRfb.instances[0]!;
    tab.dispose();
    expect(rfb.disconnected).toBe(true);
    expect(fixture.api.listenerCount('vnc:status')).toBe(0);
    expect(fixture.api.listenerCount('vnc:prompt')).toBe(0);
    expect(fixture.api.listenerCount('vnc:profilesChanged')).toBe(0);
    expect(fixture.api.listenerCount('ssh:profilesChanged')).toBe(0);
    expect(fixture.host.querySelector('.kd-vnc')).toBeNull();
  });
});

describe('toolbar', () => {
  it('starts view only and switches to control through vnc:options', async () => {
    const fixture = setup();
    const { rfb } = await connected(fixture);
    const control = buttonNamed(fixture.host, 'controlToggle');
    const cad = buttonNamed(fixture.host, 'sendCtrlAltDel');
    expect(control.getAttribute('aria-pressed')).toBe('false');
    expect(cad.disabled).toBe(true);
    control.click();
    expect(rfb.viewOnly).toBe(true);
    await flush();
    expect(fixture.api.requests('vnc:options')).toEqual([
      { sessionId: 'v1', options: { viewOnly: false, clipboardToServer: false } },
    ]);
    expect(rfb.viewOnly).toBe(false);
    expect(cad.disabled).toBe(false);
    cad.click();
    expect(rfb.ctrlAltDels).toBe(1);
    control.click();
    expect(rfb.viewOnly).toBe(true);
    await flush();
    expect(cad.disabled).toBe(true);
  });

  it('stays view only and shows the error when main refuses', async () => {
    const fixture = setup();
    const { rfb } = await connected(fixture);
    fixture.api.handle('vnc:options', () => {
      throw new Error('Refused');
    });
    buttonNamed(fixture.host, 'controlToggle').click();
    await flush();
    expect(rfb.viewOnly).toBe(true);
    expect(buttonNamed(fixture.host, 'controlToggle').getAttribute('aria-pressed')).toBe('false');
    expect(fixture.host.querySelector('.kd-vnc-status')!.textContent).toBe('Refused');
  });

  it('scales to fit and saves the choice in the state', async () => {
    const fixture = setup();
    const { rfb } = await connected(fixture);
    const changes = fixture.stateChanges;
    buttonNamed(fixture.host, 'scaleToFit').click();
    expect(rfb.scaleViewport).toBe(false);
    expect(fixture.stateChanges).toBe(changes + 1);
  });

  it('is disabled until the session is ready, except Disconnect', async () => {
    const fixture = setup();
    fixture.render({});
    await flush();
    await quickConnect(fixture.host);
    expect(buttonNamed(fixture.host, 'controlToggle').disabled).toBe(true);
    expect(buttonNamed(fixture.host, 'disconnect').disabled).toBe(false);
    expect(fixture.host.querySelector('[role=toolbar]')!.getAttribute('aria-label')).toBe(
      'toolbarLabel',
    );
  });
});

describe('clipboard', () => {
  it('receives the server clipboard only while receiving is on', async () => {
    const fixture = setup();
    const { rfb } = await connected(fixture);
    rfb.serverClipboard('before');
    expect(fixture.clipboard.written).toEqual([]);
    buttonNamed(fixture.host, 'receiveClipboard').click();
    rfb.serverClipboard('hello');
    await flush();
    expect(fixture.clipboard.written).toEqual(['hello']);
    buttonNamed(fixture.host, 'receiveClipboard').click();
    rfb.serverClipboard('after');
    expect(fixture.clipboard.written).toEqual(['hello']);
  });

  it('sends my clipboard on focus only while sending is on and control is on', async () => {
    const fixture = setup();
    const { rfb } = await connected(fixture);
    fixture.clipboard.text = 'first';
    window.dispatchEvent(new Event('focus'));
    await flush();
    expect(rfb.pasted).toEqual([]);

    buttonNamed(fixture.host, 'controlToggle').click();
    await flush();
    buttonNamed(fixture.host, 'sendClipboard').click();
    await flush();
    expect(fixture.api.requests('vnc:options').at(-1)?.options).toEqual({
      viewOnly: false,
      clipboardToServer: true,
    });
    expect(rfb.pasted).toEqual(['first']);

    // The same text is not sent twice. New text is sent on the next focus.
    window.dispatchEvent(new Event('focus'));
    await flush();
    expect(rfb.pasted).toEqual(['first']);
    fixture.clipboard.text = 'second';
    fixture.host
      .querySelector('.kd-vnc-screen')!
      .dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    await flush();
    expect(rfb.pasted).toEqual(['first', 'second']);

    buttonNamed(fixture.host, 'sendClipboard').click();
    await flush();
    fixture.clipboard.text = 'third';
    window.dispatchEvent(new Event('focus'));
    await flush();
    expect(rfb.pasted).toEqual(['first', 'second']);
  });

  async function readyTab(
    fixture: Fixture,
  ): Promise<{ tab: TabInstance<VncTabState>; rfb: FakeRfb }> {
    const tab = fixture.render({});
    await flush();
    await quickConnect(fixture.host);
    fixture.sendPort('v1');
    await flush();
    fixture.api.emit('vnc:status', { sessionId: 'v1', state: 'ready' });
    return { tab, rfb: FakeRfb.instances[0]! };
  }

  it('uses the main process clipboard channels by default', async () => {
    const fixture = setup();
    const kind = createVncTabKind({
      connectSsh: () => Promise.resolve({ connectionId: 'ssh1', title: 'Jump' }),
      api: () => fixture.api,
      loadRfb: () => Promise.resolve(FakeRfb),
      listenPorts: (listener) => {
        fixture.sendPort = (sessionId, port = new FakePort()) => {
          listener({ sessionId }, port.asPort());
          return port;
        };
        return () => undefined;
      },
    });
    const context = {
      tabId: 't1',
      setTitle: () => undefined,
      setDirty: () => undefined,
      symbolsChanged: () => undefined,
      stateChanged: () => undefined,
      services: unavailableWorkbenchServices(),
      t: translate,
    } as TabContext;
    kind.render(fixture.host, kind.restore({}), context);
    await flush();
    await quickConnect(fixture.host);
    fixture.sendPort('v1');
    await flush();
    fixture.api.emit('vnc:status', { sessionId: 'v1', state: 'ready' });
    const rfb = FakeRfb.instances[0]!;
    fixture.api.handle('vnc:clipboard:read', () => ({ text: 'from main' }));
    buttonNamed(fixture.host, 'controlToggle').click();
    await flush();
    buttonNamed(fixture.host, 'sendClipboard').click();
    await flush();
    expect(fixture.api.requests('vnc:clipboard:read')).toEqual([{ sessionId: 'v1' }]);
    expect(rfb.pasted).toEqual(['from main']);
    buttonNamed(fixture.host, 'receiveClipboard').click();
    rfb.serverClipboard('to main');
    await flush();
    expect(fixture.api.requests('vnc:clipboard:write')).toEqual([
      { sessionId: 'v1', text: 'to main' },
    ]);
  });

  it('does not write text over the limit and shows the failure', async () => {
    const fixture = setup();
    const { rfb } = await readyTab(fixture);
    buttonNamed(fixture.host, 'receiveClipboard').click();
    rfb.serverClipboard('x'.repeat(VNC_CLIPBOARD_MAX + 1));
    await flush();
    expect(fixture.api.requests('vnc:clipboard:write')).toEqual([]);
    expect(fixture.host.querySelector('.kd-vnc-status')!.textContent).toContain('clipboardFailed');
  });

  it('lists a live session as a close risk', async () => {
    const fixture = setup();
    const tab = fixture.render({});
    await flush();
    expect(tab.closeRisks?.()).toEqual([]);
    await quickConnect(fixture.host);
    expect(tab.closeRisks?.()).toEqual([]);
    fixture.api.emit('vnc:status', { sessionId: 'v1', state: 'ready' });
    expect(tab.closeRisks?.()).toEqual([
      { kind: 'ssh', label: 'closeRiskConnected {"title":"Desk"}' },
    ]);
  });

  it('handles the closed status that follows its own disconnect quietly', async () => {
    const fixture = setup();
    await readyTab(fixture);
    buttonNamed(fixture.host, 'disconnect').click();
    await flush();
    fixture.api.emit('vnc:status', { sessionId: 'v1', state: 'closed', reason: 'closed' });
    expect(fixture.host.querySelector('.kd-vnc-placeholder')!.textContent).toContain(
      'closeReason.closed',
    );
  });

  it('ignores a clipboard that cannot be read', async () => {
    const fixture = setup();
    fixture.render({});
    // The default reader fails in jsdom (no clipboard), which must not throw.
    await flush();
    expect(() => window.dispatchEvent(new Event('focus'))).not.toThrow();
  });

  it('syncs showDotCursor and kd-vnc-view-only across view-only, control, rollback, attach and tab deactivation', async () => {
    const fixture = setup();
    let resolveOptions: (() => void) | null = null;
    let rejectNext = false;
    fixture.api.handle('vnc:options', () => {
      if (rejectNext) return Promise.reject(new Error('denied'));
      return new Promise<void>((resolve) => {
        resolveOptions = resolve;
      });
    });

    const { rfb } = await readyTab(fixture);
    const screen = fixture.host.querySelector<HTMLElement>('.kd-vnc-screen')!;
    const canvas = screen.querySelector('canvas')!;
    let mouseLeaves = 0;
    canvas.addEventListener('mouseleave', () => {
      mouseLeaves += 1;
    });

    // Starts view-only: dot cursor off, view-only class present, click focuses screen.
    expect(rfb.showDotCursor).toBe(false);
    expect(screen.classList.contains('kd-vnc-view-only')).toBe(true);
    let rfbFocused = 0;
    rfb.focus = () => {
      rfbFocused += 1;
    };
    screen.click();
    expect(rfbFocused).toBe(1);

    // Enabling control flips showDotCursor on and drops kd-vnc-view-only after main confirms.
    buttonNamed(fixture.host, 'controlToggle').click();
    resolveOptions!();
    await flush();
    expect(rfb.showDotCursor).toBe(true);
    expect(screen.classList.contains('kd-vnc-view-only')).toBe(false);

    // Switching back to view-only applies immediately and dispatches mouseleave on the canvas.
    const leavesBefore = mouseLeaves;
    rejectNext = true;
    buttonNamed(fixture.host, 'controlToggle').click();
    expect(rfb.showDotCursor).toBe(false);
    expect(screen.classList.contains('kd-vnc-view-only')).toBe(true);
    expect(mouseLeaves).toBe(leavesBefore + 1);

    // On rollback failure, control mode and showDotCursor are restored.
    await flush();
    expect(rfb.showDotCursor).toBe(true);
    expect(screen.classList.contains('kd-vnc-view-only')).toBe(false);

    // Deactivating the tab dispatches mouseleave so a touch fallback canvas never lingers.
    fixture.emitActiveTab('other-tab');
    expect(mouseLeaves).toBe(leavesBefore + 2);
  });

  it('syncs cursor mode when attaching to an active control-mode session', async () => {
    const fixture = setup();
    fixture.api.handle('vnc:attach', () => ({
      state: 'ready',
      options: { viewOnly: false, clipboardToServer: false },
      pendingPrompt: null,
    }));
    fixture.render({ sessionId: 'v-attached' });
    await flush();
    fixture.sendPort('v-attached');
    await flush();
    const rfb = FakeRfb.instances[FakeRfb.instances.length - 1]!;
    const screen = fixture.host.querySelector<HTMLElement>('.kd-vnc-screen')!;
    expect(rfb.showDotCursor).toBe(true);
    expect(screen.classList.contains('kd-vnc-view-only')).toBe(false);
  });
});

describe('command', () => {
  it('opens a VNC tab', () => {
    const opened: string[] = [];
    const services = unavailableWorkbenchServices({
      openTab: (kind: string) => {
        opened.push(kind);
      },
    } as never);
    void newVncTabCommand.run(services as never);
    expect(opened).toEqual(['vnc']);
    expect(newVncTabCommand.titleKey).toBe('vnc:newConnection');
  });
});
