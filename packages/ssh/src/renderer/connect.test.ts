// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import {
  unavailableWorkbenchServices,
  type EventChannel,
  type EventPayload,
  type InvokeChannel,
  type BoafodeskApi,
  type SshConnectionState,
} from '@boafodesk/contracts';
import { connectSshWithoutShell } from './connect';
import { sshStrings } from './strings';

type Invocation = { channel: string; request: unknown };

/** A fake preload API: ssh:connect resolves when the test says so. */
class FakeApi {
  readonly calls: Invocation[] = [];
  private readonly listeners = new Map<string, Set<(payload: never) => void>>();
  private finishConnect: (value: unknown) => void = () => undefined;
  private failConnect: (error: Error) => void = () => undefined;

  readonly api = {
    invoke: (channel: InvokeChannel, request?: unknown) => {
      this.calls.push({ channel, request });
      if (channel === 'ssh:connect') {
        return new Promise((resolve, reject) => {
          this.finishConnect = resolve;
          this.failConnect = reject;
        });
      }
      return Promise.resolve(undefined);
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

  connected(connectionId = 'c1', title = 'alice@box'): Promise<void> {
    this.finishConnect({ connectionId, title });
    return flush();
  }

  connectFails(message: string): Promise<void> {
    this.failConnect(new Error(message));
    return flush();
  }

  emit<C extends EventChannel>(channel: C, payload: EventPayload<C>): void {
    for (const listener of [...(this.listeners.get(channel) ?? [])]) listener(payload as never);
  }

  listenerCount(): number {
    let count = 0;
    for (const set of this.listeners.values()) count += set.size;
    return count;
  }

  callsTo(channel: string): Invocation[] {
    return this.calls.filter((call) => call.channel === channel);
  }
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** Fills {{name}} placeholders from the real strings, so messages can be checked. */
function translate(key: string, values: Record<string, string | number> = {}): string {
  const text = sshStrings[key.replace(/^ssh:/, '')];
  if (typeof text !== 'string') return key;
  return text.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(values[name] ?? ''));
}

function setup(signal?: AbortSignal) {
  const fake = new FakeApi();
  const promptHost = document.createElement('div');
  document.body.append(promptHost);
  const statuses: SshConnectionState[] = [];
  const result = connectSshWithoutShell({
    api: fake.api,
    services: unavailableWorkbenchServices({ translate }),
    target: { profileId: 'p1' },
    promptHost,
    onStatus: (state) => statuses.push(state),
    ...(signal ? { signal } : {}),
  });
  // Keep a rejection from counting as unhandled before the test awaits it.
  result.catch(() => undefined);
  return { fake, promptHost, statuses, result };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe('connectSshWithoutShell', () => {
  it('asks for a connection without a shell, shows a prompt, answers it and resolves when ready', async () => {
    const { fake, promptHost, statuses, result } = setup();
    expect(fake.callsTo('ssh:connect')[0]?.request).toEqual({
      target: { profileId: 'p1' },
      cols: 80,
      rows: 24,
      shell: false,
    });
    await fake.connected();
    fake.emit('ssh:status', { connectionId: 'c1', state: 'authenticating' });
    fake.emit('ssh:prompt', {
      connectionId: 'c1',
      promptId: 'pr1',
      prompt: { kind: 'password', hop: 'alice@box:22', canSave: false },
    });
    // Events of other connections are ignored.
    fake.emit('ssh:status', { connectionId: 'other', state: 'ready' });

    const input = promptHost.querySelector<HTMLInputElement>('input[type="password"]');
    if (!input) throw new Error('No password field');
    expect(document.activeElement).toBe(input);
    input.value = 'pw';
    promptHost.querySelector('form')?.requestSubmit();
    expect(fake.callsTo('ssh:answer')).toEqual([
      {
        channel: 'ssh:answer',
        request: {
          connectionId: 'c1',
          promptId: 'pr1',
          answer: { kind: 'secret', value: 'pw', save: false },
        },
      },
    ]);
    expect(promptHost.childElementCount).toBe(0);

    fake.emit('ssh:status', { connectionId: 'c1', state: 'ready' });
    await expect(result).resolves.toEqual({ connectionId: 'c1', title: 'alice@box' });
    expect(statuses).toEqual(['authenticating', 'ready']);
    expect(fake.listenerCount()).toBe(0);
  });

  it('replays events that arrived before the connection id was known', async () => {
    const { fake, promptHost, result } = setup();
    fake.emit('ssh:status', { connectionId: 'c1', state: 'connecting' });
    fake.emit('ssh:prompt', {
      connectionId: 'c1',
      promptId: 'pr1',
      prompt: {
        kind: 'host-key-unknown',
        hop: 'alice@box:22',
        keyType: 'ssh-ed25519',
        fingerprint: 'SHA256:x',
      },
    });
    expect(promptHost.childElementCount).toBe(0);
    await fake.connected();
    expect(promptHost.textContent).toContain('SHA256:x');
    promptHost.querySelector('form')?.requestSubmit();
    expect(fake.callsTo('ssh:answer')[0]?.request).toMatchObject({
      answer: { kind: 'host-key', accept: true },
    });
    fake.emit('ssh:status', { connectionId: 'c1', state: 'ready' });
    await expect(result).resolves.toMatchObject({ connectionId: 'c1' });
  });

  it('resolves when ready arrived before ssh:connect returned', async () => {
    const { fake, result } = setup();
    fake.emit('ssh:status', { connectionId: 'c1', state: 'ready' });
    await fake.connected();
    await expect(result).resolves.toEqual({ connectionId: 'c1', title: 'alice@box' });
  });

  it('rejects with the reason on an error status and cleans up', async () => {
    const { fake, promptHost, result } = setup();
    await fake.connected();
    fake.emit('ssh:prompt', {
      connectionId: 'c1',
      promptId: 'pr1',
      prompt: { kind: 'password', hop: 'alice@box:22', canSave: false },
    });
    expect(promptHost.childElementCount).toBe(1);
    fake.emit('ssh:status', { connectionId: 'c1', state: 'error', message: 'Auth failed' });
    await expect(result).rejects.toThrow('Could not connect: Auth failed');
    expect(promptHost.childElementCount).toBe(0);
    expect(fake.listenerCount()).toBe(0);
  });

  it('keeps key problems visible above the password prompt', async () => {
    const { fake, promptHost } = setup();
    await fake.connected();
    fake.emit('ssh:status', {
      connectionId: 'c1',
      state: 'authenticating',
      hop: 'alice@box:22',
      message: 'Cannot read key /k.pem: ENOENT',
    });
    fake.emit('ssh:status', { connectionId: 'c1', state: 'authenticating', hop: 'alice@box:22' });
    fake.emit('ssh:prompt', {
      connectionId: 'c1',
      promptId: 'pr1',
      prompt: { kind: 'password', hop: 'alice@box:22', canSave: false },
    });
    const panel = promptHost.firstElementChild;
    expect(panel?.firstElementChild?.textContent).toBe('Cannot read key /k.pem: ENOENT');
    expect(panel?.querySelector('form')).not.toBeNull();
  });

  it('rejects with file and line on a host key mismatch', async () => {
    const { fake, result } = setup();
    await fake.connected();
    fake.emit('ssh:status', {
      connectionId: 'c1',
      state: 'error',
      hop: 'alice@box:22',
      message: 'refused',
      hostKeyMismatch: {
        hop: 'alice@box:22',
        keyType: 'ssh-ed25519',
        fingerprint: 'SHA256:new',
        knownFingerprint: 'SHA256:old',
        file: '/home/a/.ssh/known_hosts',
        line: 3,
        reason: 'changed',
      },
    });
    await expect(result).rejects.toThrow(
      'The host key of alice@box:22 has changed (/home/a/.ssh/known_hosts, line 3)',
    );
  });

  it('rejects when the connection closes before it is ready, or ssh:connect fails', async () => {
    const first = setup();
    await first.fake.connected();
    first.fake.emit('ssh:status', { connectionId: 'c1', state: 'closed' });
    await expect(first.result).rejects.toThrow('closed before it was ready');

    const second = setup();
    await second.fake.connectFails('No such profile');
    await expect(second.result).rejects.toThrow('Could not connect: No such profile');
    expect(second.fake.listenerCount()).toBe(0);
  });

  it('rejects when the user cancels a prompt', async () => {
    const { fake, promptHost, result } = setup();
    await fake.connected();
    fake.emit('ssh:prompt', {
      connectionId: 'c1',
      promptId: 'pr1',
      prompt: { kind: 'password', hop: 'alice@box:22', canSave: false },
    });
    const cancel = [...promptHost.querySelectorAll('button')].find(
      (button) => button.textContent === 'Cancel',
    );
    cancel?.click();
    await expect(result).rejects.toThrow('Connecting was cancelled.');
    expect(fake.callsTo('ssh:answer')[0]?.request).toMatchObject({ answer: { kind: 'cancel' } });
    expect(promptHost.childElementCount).toBe(0);
  });

  it('rejects on abort and ends the connection, even before its id is known', async () => {
    const early = new AbortController();
    const first = setup(early.signal);
    early.abort();
    await expect(first.result).rejects.toThrow('Connecting was stopped.');
    expect(first.fake.callsTo('ssh:disconnect')).toEqual([]);
    await first.fake.connected('c9');
    expect(first.fake.callsTo('ssh:disconnect')[0]?.request).toEqual({ connectionId: 'c9' });

    const later = new AbortController();
    const second = setup(later.signal);
    await second.fake.connected('c2');
    second.fake.emit('ssh:prompt', {
      connectionId: 'c2',
      promptId: 'pr1',
      prompt: { kind: 'password', hop: 'alice@box:22', canSave: false },
    });
    later.abort();
    await expect(second.result).rejects.toThrow('Connecting was stopped.');
    expect(second.fake.callsTo('ssh:disconnect')[0]?.request).toEqual({ connectionId: 'c2' });
    expect(second.promptHost.childElementCount).toBe(0);
    expect(second.fake.listenerCount()).toBe(0);
  });

  it('rejects at once for a signal that is already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const { fake, result } = setup(controller.signal);
    await expect(result).rejects.toThrow('Connecting was stopped.');
    expect(fake.callsTo('ssh:connect')).toEqual([]);
  });
});
