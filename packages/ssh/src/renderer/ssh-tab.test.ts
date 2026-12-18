// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  unavailableWorkbenchServices,
  type EventChannel,
  type EventPayload,
  type InvokeChannel,
  type BoafodeskApi,
  type TabContext,
  type TerminalView,
  type TerminalViewOptions,
} from '@boafodesk/contracts';
import { mountSshTab } from './ssh-tab';
import { sshTabStateSchema, type SshTabState } from './tab-state';

type Invocation = { channel: string; request: unknown };

class FakeApi {
  readonly calls: Invocation[] = [];
  readonly handlers = new Map<string, (request: never) => unknown>();
  private readonly listeners = new Map<string, Set<(payload: never) => void>>();

  readonly api = {
    invoke: (channel: InvokeChannel, request?: unknown) => {
      this.calls.push({ channel, request });
      const handler = this.handlers.get(channel);
      return Promise.resolve(handler ? handler(request as never) : undefined);
    },
    on: (channel: EventChannel, listener: (payload: never) => void) => {
      const set = this.listeners.get(channel) ?? new Set();
      set.add(listener);
      this.listeners.set(channel, set);
      return () => set.delete(listener);
    },
    windowId: 1,
    platform: 'linux',
    grantDroppedFiles: () => Promise.resolve([]),
  } as unknown as BoafodeskApi;

  emit<C extends EventChannel>(channel: C, payload: EventPayload<C>): void {
    for (const listener of [...(this.listeners.get(channel) ?? [])]) listener(payload as never);
  }

  callsTo(channel: string): Invocation[] {
    return this.calls.filter((call) => call.channel === channel);
  }
}

interface Harness {
  fake: FakeApi;
  host: HTMLElement;
  options: TerminalViewOptions;
  view: TerminalView & {
    write: ReturnType<typeof vi.fn>;
    notice: ReturnType<typeof vi.fn>;
    redraw: ReturnType<typeof vi.fn>;
  };
  titles: string[];
  emitActiveTab(tabId: string): void;
  mount(state: SshTabState, settings?: Record<string, unknown>): ReturnType<typeof mountSshTab>;
}

const strings: Record<string, string> = {
  placeholderDetached: 'This session is no longer running.',
  reconnect: 'Reconnect',
  mismatchTitle: 'Warning: the host key has changed',
};

function harness(): Harness {
  const fake = new FakeApi();
  const host = document.createElement('div');
  document.body.append(host);
  const titles: string[] = [];
  const activeListeners = new Set<(tab: { tabId: string } | null) => void>();
  const view = {
    cols: 100,
    rows: 30,
    write: vi.fn(),
    notice: vi.fn(),
    fit: vi.fn(),
    redraw: vi.fn(),
    focus: vi.fn(),
    clear: vi.fn(),
    dispose: vi.fn(),
  };
  const result = {
    fake,
    host,
    titles,
    view,
    emitActiveTab(tabId: string) {
      for (const listener of activeListeners) listener({ tabId });
    },
  } as unknown as Harness;
  result.mount = (state, settings = {}) => {
    const context: TabContext = {
      tabId: 'tab1',
      setTitle: (title) => titles.push(title),
      setDirty: () => undefined,
      symbolsChanged: () => undefined,
      stateChanged: () => undefined,
      services: unavailableWorkbenchServices({
        onActiveTabChange: (listener) => {
          activeListeners.add(listener as (tab: { tabId: string } | null) => void);
          return () => activeListeners.delete(listener as (tab: { tabId: string } | null) => void);
        },
        settings: {
          get: <T>(key: string) => settings[key] as T,
          set: () => Promise.resolve(),
          onChange: () => () => undefined,
        },
        translate: (key) => key,
      }),
      t: (key, values) => {
        const name = key.replace(/^ssh:/, '');
        return (strings[name] ?? name) + (values ? ` ${JSON.stringify(values)}` : '');
      },
    };
    return mountSshTab(
      host,
      state,
      context,
      (_element, options) => {
        result.options = options;
        return view;
      },
      fake.api,
    );
  };
  return result;
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      disconnect(): void {}
    },
  );
});

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

describe('SSH tab', () => {
  it('connects, asks for a password, then streams data once ready', async () => {
    const h = harness();
    h.fake.handlers.set('ssh:connect', () => ({ connectionId: 'c1', title: 'me@example.com' }));
    const state = sshTabStateSchema.parse({ target: { host: 'example.com', username: 'me' } });
    const tab = h.mount(state);
    await flush();

    expect(h.fake.callsTo('ssh:connect')[0]?.request).toEqual({
      target: { host: 'example.com', username: 'me' },
      cols: 100,
      rows: 30,
    });
    expect(tab.serialize()).toMatchObject({ connectionId: 'c1', title: 'me@example.com' });
    expect(tab.remote?.()).toBeNull();

    h.fake.emit('ssh:status', {
      connectionId: 'c1',
      state: 'authenticating',
      hop: 'me@example.com:22',
    });
    expect(h.titles.at(-1)).toContain('state.authenticating');
    expect(h.host.querySelector('.kd-ssh-status')?.textContent).toContain(
      'statusBadge.authenticating',
    );
    h.fake.emit('ssh:prompt', {
      connectionId: 'c1',
      promptId: 'q1',
      prompt: { kind: 'password', hop: 'me@example.com:22', canSave: true },
    });
    const form = h.host.querySelector('form');
    expect(form).not.toBeNull();
    const input = form?.querySelector<HTMLInputElement>('input[type=password]');
    if (!input || !form) throw new Error('password form missing');
    input.value = 'hunter2';
    form.requestSubmit();
    await flush();

    expect(h.fake.callsTo('ssh:answer')).toEqual([
      {
        channel: 'ssh:answer',
        request: {
          connectionId: 'c1',
          promptId: 'q1',
          answer: { kind: 'secret', value: 'hunter2', save: false },
        },
      },
    ]);
    expect(h.host.querySelector('form')).toBeNull();

    h.fake.emit('ssh:status', { connectionId: 'c1', state: 'ready' });
    expect(tab.remote?.()?.connectionId).toBe('c1');
    expect(h.titles.at(-1)).toBe('me@example.com');
    expect(h.host.querySelector('.kd-ssh-status')?.textContent).toBe('statusBadge.ready');

    h.fake.emit('ssh:data', { connectionId: 'c1', data: 'hello' });
    h.fake.emit('ssh:data', { connectionId: 'other', data: 'ignored' });
    expect(h.view.write).toHaveBeenCalledTimes(1);
    expect(h.view.write).toHaveBeenCalledWith('hello');

    h.options.onInput('ls\r');
    h.options.onResize(120, 40);
    await flush();
    expect(h.fake.callsTo('ssh:write').at(-1)?.request).toEqual({
      connectionId: 'c1',
      data: 'ls\r',
    });
    expect(h.fake.callsTo('ssh:resize').at(-1)?.request).toEqual({
      connectionId: 'c1',
      cols: 120,
      rows: 40,
    });
  });

  it('rejects host-key-unknown prompt on Escape', async () => {
    const h = harness();
    h.fake.handlers.set('ssh:connect', () => ({ connectionId: 'c1', title: 't' }));
    h.mount(sshTabStateSchema.parse({ target: { host: 'h' } }));
    await flush();
    h.fake.emit('ssh:prompt', {
      connectionId: 'c1',
      promptId: 'q1',
      prompt: {
        kind: 'host-key-unknown',
        hop: 'h:22',
        keyType: 'ssh-ed25519',
        fingerprint: 'SHA256:x',
      },
    });
    h.host
      .querySelector('form')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await flush();
    expect(h.fake.callsTo('ssh:answer')[0]?.request).toMatchObject({
      answer: { kind: 'host-key', accept: false },
    });
  });

  it('shows a placeholder with Reconnect when the connection is gone', async () => {
    const h = harness();
    h.fake.handlers.set('ssh:attach', () => null);
    h.fake.handlers.set('ssh:connect', () => ({ connectionId: 'c2', title: 'again' }));
    const tab = h.mount(
      sshTabStateSchema.parse({ target: { host: 'h' }, title: 'h', connectionId: 'old' }),
    );
    await flush();

    expect(h.host.textContent).toContain('This session is no longer running.');
    expect(h.fake.callsTo('ssh:connect')).toHaveLength(0);
    // Still saved as a restored tab, so a later restore shows the placeholder again.
    expect(tab.serialize().connectionId).toBe('old');

    const button = [...h.host.querySelectorAll('button')].find(
      (b) => b.textContent === 'Reconnect',
    );
    button?.click();
    await flush();
    expect(h.fake.callsTo('ssh:connect')).toHaveLength(1);
    expect(tab.serialize().connectionId).toBe('c2');
  });

  it('sends nothing for a tab opened from an address until Connect', async () => {
    const h = harness();
    h.fake.handlers.set('ssh:connect', () => ({ connectionId: 'c3', title: 'me@h' }));
    const tab = h.mount(
      sshTabStateSchema.parse({ target: { host: 'h', port: 22, username: 'me' }, confirm: true }),
    );
    await flush();

    expect(h.host.textContent).toContain('me@h');
    expect(h.fake.calls).toEqual([]);
    expect(tab.serialize().confirm).toBe(true);

    const button = [...h.host.querySelectorAll('button')].find(
      (b) => b.textContent === 'confirmConnect',
    );
    button?.click();
    await flush();
    expect(h.fake.callsTo('ssh:connect')).toHaveLength(1);
    expect(tab.serialize().confirm).toBeUndefined();
  });

  it('asks main for a forward address and opens it in the API client', async () => {
    const h = harness();
    const forward = {
      forwardId: 'f1',
      spec: { type: 'local', bindHost: '127.0.0.1', bindPort: 0, destHost: 'db', destPort: 80 },
      boundPort: 8080,
      state: 'listening',
    };
    h.fake.handlers.set('ssh:connect', () => ({ connectionId: 'c1', title: 'h' }));
    h.fake.handlers.set('ssh:forward:list', () => [forward]);
    h.fake.handlers.set('ssh:forward:link', () => ({
      kind: 'http',
      text: 'http://127.0.0.1:8080/',
    }));
    h.fake.handlers.set('link:resolve', () => ({ ok: false, error: 'host' }));
    h.mount(sshTabStateSchema.parse({ target: { host: 'h' } }));
    await flush();
    const click = (text: string): void =>
      [...h.host.querySelectorAll('button')].find((b) => b.textContent === text)?.click();
    click('forwards');
    await flush();
    click('forwardOpenApi');
    await flush();
    expect(h.fake.callsTo('ssh:forward:link')[0]?.request).toEqual({
      connectionId: 'c1',
      forwardId: 'f1',
    });
    expect(h.fake.callsTo('link:resolve')[0]?.request).toEqual({
      text: 'http://127.0.0.1:8080/',
      remember: false,
    });
  });

  it('stays a placeholder when its saved state is restored again', async () => {
    const first = harness();
    first.fake.handlers.set('ssh:attach', () => null);
    const firstTab = first.mount(
      sshTabStateSchema.parse({ target: { host: 'h' }, title: 'h', connectionId: 'old' }),
    );
    await flush();
    const saved = firstTab.serialize();

    const second = harness();
    second.fake.handlers.set('ssh:attach', () => null);
    second.mount(sshTabStateSchema.parse(saved));
    await flush();
    expect(second.host.textContent).toContain('This session is no longer running.');
    expect(second.fake.callsTo('ssh:connect')).toHaveLength(0);
  });

  it('reconnects on its own only when the setting is on', async () => {
    const h = harness();
    h.fake.handlers.set('ssh:attach', () => null);
    h.fake.handlers.set('ssh:connect', () => ({ connectionId: 'c3', title: 't' }));
    h.mount(sshTabStateSchema.parse({ target: { host: 'h' }, connectionId: 'old' }), {
      'ssh.autoReconnect': true,
    });
    await flush();
    expect(h.fake.callsTo('ssh:connect')).toHaveLength(1);
  });

  it('restores prompts and scrollback from attach', async () => {
    const h = harness();
    h.fake.handlers.set('ssh:attach', () => ({
      scrollback: 'old output',
      state: 'authenticating',
      pendingPrompt: {
        promptId: 'q9',
        prompt: { kind: 'password', hop: 'h', canSave: false },
      },
    }));
    h.mount(sshTabStateSchema.parse({ target: { host: 'h' }, connectionId: 'live' }));
    await flush();
    expect(h.view.write).toHaveBeenCalledWith('old output');
    expect(h.host.querySelector('form')).not.toBeNull();
  });

  it('blocks on a host key mismatch and names the file and line', async () => {
    const h = harness();
    h.fake.handlers.set('ssh:connect', () => ({ connectionId: 'c1', title: 't' }));
    h.mount(sshTabStateSchema.parse({ target: { host: 'h' } }));
    await flush();
    h.fake.emit('ssh:status', {
      connectionId: 'c1',
      state: 'error',
      hostKeyMismatch: {
        hop: 'h:22',
        keyType: 'ssh-ed25519',
        fingerprint: 'SHA256:new',
        knownFingerprint: 'SHA256:old',
        file: '/home/me/.ssh/known_hosts',
        line: 7,
        reason: 'changed',
      },
    });
    const dialog = h.host.querySelector<HTMLElement>('[role=alertdialog]');
    expect(dialog?.getAttribute('aria-modal')).toBe('true');
    const describedBy = dialog?.getAttribute('aria-describedby') ?? '';
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy)).not.toBeNull();
    const text = dialog?.textContent ?? '';
    expect(text).toContain('SHA256:new');
    expect(text).toContain('SHA256:old');
    expect(text).toContain('/home/me/.ssh/known_hosts:7');

    const buttons = [...(dialog?.querySelectorAll('button') ?? [])];
    const [forget, retry] = buttons;
    retry?.focus();
    dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(document.activeElement).toBe(forget);
    dialog?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }),
    );
    expect(document.activeElement).toBe(retry);
  });

  it('reports the folder from OSC 7 through remote()', async () => {
    const h = harness();
    h.fake.handlers.set('ssh:connect', () => ({ connectionId: 'c1', title: 't' }));
    const tab = h.mount(sshTabStateSchema.parse({ target: { host: 'h' } }));
    await flush();
    h.fake.emit('ssh:status', { connectionId: 'c1', state: 'ready' });
    const remote = tab.remote?.();
    const seen: string[] = [];
    remote?.onCwdChange((cwd) => seen.push(cwd));
    expect(remote?.cwd()).toBeNull();
    h.options.onCwd?.('/srv/app', 'h');
    expect(remote?.cwd()).toBe('/srv/app');
    expect(seen).toEqual(['/srv/app']);
    remote?.sendText('echo hi\n');
    await flush();
    expect(h.fake.callsTo('ssh:write').at(-1)?.request).toEqual({
      connectionId: 'c1',
      data: 'echo hi\n',
    });
  });

  it('only detaches on dispose and disconnects on close', async () => {
    const h = harness();
    h.fake.handlers.set('ssh:connect', () => ({ connectionId: 'c1', title: 't' }));
    const first = h.mount(sshTabStateSchema.parse({ target: { host: 'h' } }));
    await flush();
    first.dispose();
    expect(h.fake.callsTo('ssh:disconnect')).toHaveLength(0);
    expect(h.view.dispose).toHaveBeenCalled();

    const second = h.mount(sshTabStateSchema.parse({ target: { host: 'h' } }));
    await flush();
    await second.close?.();
    expect(h.fake.callsTo('ssh:disconnect')).toEqual([
      { channel: 'ssh:disconnect', request: { connectionId: 'c1' } },
    ]);
  });

  it('lists a connected session as a close risk', async () => {
    const h = harness();
    h.fake.handlers.set('ssh:connect', () => ({ connectionId: 'c1', title: 't' }));
    const tab = h.mount(sshTabStateSchema.parse({ target: { host: 'h' } }));
    await flush();
    expect(await tab.closeRisks?.()).toEqual([]);
    h.fake.emit('ssh:status', { connectionId: 'c1', state: 'ready' });
    const risks = await tab.closeRisks?.();
    expect(risks).toHaveLength(1);
    expect(risks?.[0]?.kind).toBe('ssh');
    expect(risks?.[0]?.label).toContain('closeRiskConnected');
  });
});

describe('SSH tab duplicate', () => {
  it('copies the target and the reported folder, never the connection or forwards', async () => {
    const h = harness();
    h.fake.handlers.set('ssh:connect', () => ({ connectionId: 'c1', title: 'me@box' }));
    const tab = h.mount(sshTabStateSchema.parse({ target: { profileId: 'p1' } }));
    await flush();
    h.fake.emit('ssh:status', { connectionId: 'c1', state: 'ready' });

    await expect(tab.duplicate?.()).resolves.toEqual({
      target: { profileId: 'p1' },
      title: 'me@box',
      skipForwards: true,
    });
    h.options.onCwd?.("/srv/it's here", 'box');
    await expect(tab.duplicate?.()).resolves.toEqual({
      target: { profileId: 'p1' },
      title: 'me@box',
      skipForwards: true,
      startFolder: "/srv/it's here",
    });
  });

  it('connects without forwards and changes folder once the shell is ready', async () => {
    const h = harness();
    h.fake.handlers.set('ssh:connect', () => ({ connectionId: 'c2', title: 'me@box' }));
    const tab = h.mount(
      sshTabStateSchema.parse({
        target: { host: 'box', username: 'me' },
        skipForwards: true,
        startFolder: "/srv/it's here",
      }),
    );
    await flush();
    expect(h.fake.callsTo('ssh:connect')[0]?.request).toEqual({
      target: { host: 'box', username: 'me' },
      cols: 100,
      rows: 30,
      forwards: false,
    });
    h.fake.emit('ssh:status', { connectionId: 'c2', state: 'authenticating' });
    expect(h.fake.callsTo('ssh:write')).toEqual([]);

    h.fake.emit('ssh:status', { connectionId: 'c2', state: 'ready' });
    await flush();
    expect(h.fake.callsTo('ssh:write').map((call) => call.request)).toEqual([
      { connectionId: 'c2', data: "cd '/srv/it'\\''s here'\r" },
    ]);
    expect(tab.serialize()).not.toHaveProperty('startFolder');
    expect(tab.serialize()).toMatchObject({ skipForwards: true });

    // A later ready, after a reconnect, does not change folder again.
    h.fake.emit('ssh:status', { connectionId: 'c2', state: 'ready' });
    await flush();
    expect(h.fake.callsTo('ssh:write')).toHaveLength(1);
  });

  it('sends nothing and says so when the folder is not safe to type', async () => {
    const h = harness();
    h.fake.handlers.set('ssh:connect', () => ({ connectionId: 'c3', title: 'me@box' }));
    const tab = h.mount(
      sshTabStateSchema.parse({
        target: { host: 'box' },
        skipForwards: true,
        startFolder: '/tmp/x\n touch pwned',
      }),
    );
    await flush();
    h.fake.emit('ssh:status', { connectionId: 'c3', state: 'ready' });
    await flush();
    expect(h.fake.callsTo('ssh:write')).toEqual([]);
    expect(h.view.notice).toHaveBeenCalledWith('noticeFolderSkipped');
    expect(tab.serialize()).not.toHaveProperty('startFolder');
  });

  it('redraws the terminal view when its tab activates even behind an overlay and unsubscribes on dispose', async () => {
    const h = harness();
    h.fake.handlers.set('ssh:connect', () => ({ connectionId: 'c4', title: 'me@box' }));
    const tab = h.mount(sshTabStateSchema.parse({ target: { host: 'box' }, confirm: true }));
    await flush();
    expect(h.view.redraw).not.toHaveBeenCalled();
    h.emitActiveTab('other');
    expect(h.view.redraw).not.toHaveBeenCalled();
    h.emitActiveTab('tab1');
    expect(h.view.redraw).toHaveBeenCalledTimes(1);
    tab.dispose();
    h.emitActiveTab('tab1');
    expect(h.view.redraw).toHaveBeenCalledTimes(1);
  });
});
