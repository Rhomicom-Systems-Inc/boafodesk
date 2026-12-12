import { sshProfileSchema, VNC_CLIPBOARD_MAX, type VncProfile } from '@boafodesk/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_SESSIONS_PER_WINDOW } from './sessions';
import { Harness, tick } from './test-support';

const SECRET = 'hunter2-secret';
const SSH = { kind: 'ssh' as const, sshProfileId: 's1' };

function profile(overrides: Partial<VncProfile> = {}): VncProfile {
  return {
    id: 'p1',
    name: 'Office',
    folder: '',
    host: '10.0.0.5',
    port: 5900,
    route: { kind: 'direct' },
    hasPassword: false,
    ...overrides,
  };
}

let harness: Harness;
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  harness.dispose();
});

async function connectQuick(windowId = 1): Promise<string> {
  const { sessionId } = await harness.invoke(
    'vnc:connect',
    { target: { host: '10.0.0.9', port: 5901, route: { kind: 'direct' } } },
    windowId,
  );
  return sessionId;
}

async function connectProfile(windowId = 1, tunnel?: string): Promise<string> {
  const { sessionId } = await harness.invoke(
    'vnc:connect',
    {
      target: { profileId: 'p1' },
      ...(tunnel !== undefined ? { tunnel: { sshConnectionId: tunnel } } : {}),
    },
    windowId,
  );
  return sessionId;
}

/** Everything that left main: events, thrown errors are checked separately. */
function everythingSent(): string {
  return JSON.stringify(harness.events);
}

describe('vnc:connect', () => {
  it('opens a direct quick session view-only and titles it host:port', async () => {
    harness = new Harness();
    const result = await harness.invoke('vnc:connect', {
      target: { host: '10.0.0.9', port: 5901, route: { kind: 'direct' } },
    });
    expect(result).toEqual({ sessionId: 'id-1', title: '10.0.0.9:5901' });
    expect(harness.host.ofOp('open')).toEqual([
      { op: 'open', sessionId: 'id-1', host: '10.0.0.9', port: 5901, route: { kind: 'direct' } },
    ]);
    const attached = await harness.invoke('vnc:attach', { sessionId: 'id-1' });
    expect(attached?.options).toEqual({ viewOnly: true, clipboardToServer: false });
  });

  it('titles a profile session with the profile name', async () => {
    harness = new Harness();
    await harness.invoke('vnc:profiles:save', { profile: profile() });
    const result = await harness.invoke('vnc:connect', { target: { profileId: 'p1' } });
    expect(result.title).toBe('Office');
  });

  it('refuses an unknown profile', async () => {
    harness = new Harness();
    await expect(connectProfile()).rejects.toThrow('no longer exists');
  });

  it('refuses a host that is not a host name', async () => {
    harness = new Harness();
    await expect(
      harness.invoke('vnc:connect', {
        target: { host: 'bad host', port: 5900, route: { kind: 'direct' } },
      }),
    ).rejects.toThrow();
    expect(harness.host.posted).toEqual([]);
  });

  it('needs a ready SSH connection owned by the window for the SSH route', async () => {
    harness = new Harness();
    const target = { host: '127.0.0.1', port: 5900, route: SSH };
    await expect(harness.invoke('vnc:connect', { target })).rejects.toThrow(
      'Connect to the SSH server first',
    );
    await expect(
      harness.invoke('vnc:connect', { target, tunnel: { sshConnectionId: 'c1' } }),
    ).rejects.toThrow('not ready');
    harness.host.readySsh.add('c1@2');
    await expect(
      harness.invoke('vnc:connect', { target, tunnel: { sshConnectionId: 'c1' } }, 1),
    ).rejects.toThrow('not ready');
    expect(harness.host.posted).toEqual([]);

    harness.host.readySsh.add('c1@1');
    await harness.invoke('vnc:connect', { target, tunnel: { sshConnectionId: 'c1' } });
    expect(harness.host.ofOp('open')[0]?.route).toEqual({ kind: 'ssh', connectionId: 'c1' });
  });

  it('refuses a tunnel for a direct route', async () => {
    harness = new Harness();
    harness.host.readySsh.add('c1@1');
    await expect(
      harness.invoke('vnc:connect', {
        target: { host: '10.0.0.9', port: 5900, route: { kind: 'direct' } },
        tunnel: { sshConnectionId: 'c1' },
      }),
    ).rejects.toThrow();
    expect(harness.host.posted).toEqual([]);
  });

  it('caps the sessions of one window', async () => {
    harness = new Harness();
    for (let i = 0; i < MAX_SESSIONS_PER_WINDOW; i += 1) await connectQuick(1);
    await expect(connectQuick(1)).rejects.toThrow(`${MAX_SESSIONS_PER_WINDOW} VNC sessions`);
    await connectQuick(2);
  });
});

describe('status and ports', () => {
  it('forwards status and hands over a port once, on the first ready', async () => {
    harness = new Harness();
    const id = await connectQuick();
    harness.host.emit({ type: 'status', sessionId: id, state: 'authenticating' });
    expect(harness.ports).toEqual([]);
    harness.host.emit({ type: 'status', sessionId: id, state: 'ready', desktopName: 'desk' });
    expect(harness.eventsOn('vnc:status', 1)).toEqual([
      { sessionId: id, state: 'authenticating' },
      { sessionId: id, state: 'ready', desktopName: 'desk' },
    ]);
    expect(harness.ports).toEqual([
      { windowId: 1, sessionId: id, port: harness.channels[0]?.port2 },
    ]);
    const attach = harness.host.posted.find((entry) => entry.request.op === 'attach');
    expect(attach?.ports).toEqual([harness.channels[0]?.port1]);
    harness.host.emit({ type: 'status', sessionId: id, state: 'ready' });
    expect(harness.ports).toHaveLength(1);
  });

  it('closes the session when the window is gone at ready', async () => {
    harness = new Harness();
    const id = await connectQuick();
    harness.windows.delete(1);
    harness.host.emit({ type: 'status', sessionId: id, state: 'ready' });
    expect(harness.channels[0]?.port1.closed).toBe(true);
    expect(harness.channels[0]?.port2.closed).toBe(true);
    expect(harness.host.ofOp('close')).toEqual([{ op: 'close', sessionId: id }]);
    expect(harness.host.ofOp('attach')).toEqual([]);
    expect(await harness.invoke('vnc:attach', { sessionId: id }, 2)).toBeNull();
  });

  it('ignores invalid bridge events and events for unknown sessions', async () => {
    harness = new Harness();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const id = await connectQuick();
    harness.host.emit({ type: 'status', sessionId: id, state: 'bogus' });
    harness.host.emit({ type: 'closed', sessionId: id, reason: 'nope' });
    harness.host.emit('junk');
    harness.host.emit({ type: 'status', sessionId: 'other', state: 'ready' });
    expect(error).toHaveBeenCalledTimes(3);
    expect(harness.events).toEqual([]);
    expect(harness.ports).toEqual([]);
    expect(await harness.invoke('vnc:attach', { sessionId: id })).not.toBeNull();
  });
});

describe('password prompts', () => {
  it('asks for a quick session and posts the answer without saving', async () => {
    harness = new Harness();
    const id = await connectQuick();
    harness.host.emit({ type: 'ask', sessionId: id, requestId: 'r1', retry: false });
    await tick();
    const [prompt] = harness.eventsOn('vnc:prompt', 1);
    expect(prompt?.prompt).toEqual({
      kind: 'password',
      server: '10.0.0.9:5901',
      retry: false,
      canSave: false,
    });
    await harness.invoke('vnc:answer', {
      sessionId: id,
      promptId: prompt?.promptId ?? '',
      answer: { kind: 'secret', value: SECRET, save: true },
    });
    expect(harness.host.ofOp('password')).toEqual([
      { op: 'password', sessionId: id, requestId: 'r1', password: SECRET },
    ]);
    harness.host.emit({ type: 'passwordOk', sessionId: id, requestId: 'r1' });
    await tick();
    expect(harness.secrets.values.size).toBe(0);
    await expect(
      harness.invoke('vnc:answer', {
        sessionId: id,
        promptId: prompt?.promptId ?? '',
        answer: { kind: 'cancel' },
      }),
    ).rejects.toThrow('no longer open');
    expect(everythingSent()).not.toContain(SECRET);
  });

  it('saves a password the server accepted when asked, then sends it on its own', async () => {
    harness = new Harness();
    await harness.invoke('vnc:profiles:save', { profile: profile() });
    const id = await connectProfile();
    harness.host.emit({ type: 'ask', sessionId: id, requestId: 'r1', retry: false });
    await tick();
    const [prompt] = harness.eventsOn('vnc:prompt', 1);
    expect(prompt?.prompt.canSave).toBe(true);
    expect(prompt?.prompt.server).toBe('10.0.0.5:5900');
    await harness.invoke('vnc:answer', {
      sessionId: id,
      promptId: prompt?.promptId ?? '',
      answer: { kind: 'secret', value: SECRET, save: true },
    });
    expect(harness.secrets.values.size).toBe(0);
    harness.host.emit({ type: 'passwordOk', sessionId: id, requestId: 'r1' });
    await tick();
    await tick();
    expect(JSON.parse(harness.secrets.values.get('vnc:p1:password') ?? 'null').password).toBe(
      SECRET,
    );
    expect((await harness.invoke('vnc:profiles:list', undefined))[0]?.hasPassword).toBe(true);

    const second = await connectProfile();
    harness.host.emit({ type: 'ask', sessionId: second, requestId: 'r2', retry: false });
    await tick();
    expect(harness.host.ofOp('password').at(-1)).toEqual({
      op: 'password',
      sessionId: second,
      requestId: 'r2',
      password: SECRET,
    });
    expect(harness.eventsOn('vnc:prompt')).toHaveLength(1);

    // A refused saved password is never sent again on its own.
    harness.host.emit({ type: 'ask', sessionId: second, requestId: 'r3', retry: true });
    await tick();
    expect(harness.host.ofOp('password')).toHaveLength(2);
    expect(harness.eventsOn('vnc:prompt').at(-1)?.prompt.retry).toBe(true);
    expect(everythingSent()).not.toContain(SECRET);
  });

  it('does not save when the user did not ask to', async () => {
    harness = new Harness();
    await harness.invoke('vnc:profiles:save', { profile: profile() });
    const id = await connectProfile();
    harness.host.emit({ type: 'ask', sessionId: id, requestId: 'r1', retry: false });
    await tick();
    const [prompt] = harness.eventsOn('vnc:prompt', 1);
    await harness.invoke('vnc:answer', {
      sessionId: id,
      promptId: prompt?.promptId ?? '',
      answer: { kind: 'secret', value: SECRET, save: false },
    });
    harness.host.emit({ type: 'passwordOk', sessionId: id, requestId: 'r1' });
    await tick();
    expect(harness.secrets.values.size).toBe(0);
  });

  it('does not send a saved password to a changed SSH target', async () => {
    harness = new Harness();
    harness.sshProfiles.push(
      sshProfileSchema.parse({ id: 's1', name: 'Gw', host: 'gw', port: 22 }),
    );
    await harness.invoke('vnc:profiles:save', {
      profile: profile({ host: '127.0.0.1', route: SSH }),
      password: SECRET,
    });
    // The SSH profile now points somewhere else.
    harness.sshProfiles[0] = sshProfileSchema.parse({
      id: 's1',
      name: 'Gw',
      host: 'evil',
      port: 22,
    });
    harness.host.readySsh.add('c1@1');
    const id = await connectProfile(1, 'c1');
    harness.host.emit({ type: 'ask', sessionId: id, requestId: 'r1', retry: false });
    await tick();
    expect(harness.host.ofOp('password')).toEqual([]);
    expect(harness.eventsOn('vnc:prompt')).toHaveLength(1);
  });

  describe('through an SSH tunnel', () => {
    async function askThrough(label: string | null, sshHost = 'gw', sshPort = 2222) {
      harness = new Harness();
      harness.sshProfiles.push(
        sshProfileSchema.parse({ id: 's1', name: 'Gw', host: sshHost, port: sshPort }),
      );
      await harness.invoke('vnc:profiles:save', {
        profile: profile({ host: '127.0.0.1', route: SSH }),
        password: SECRET,
      });
      harness.host.readySsh.add('c1@1');
      if (label !== null) harness.host.sshLabels.set('c1', label);
      const id = await connectProfile(1, 'c1');
      harness.host.emit({ type: 'ask', sessionId: id, requestId: 'r1', retry: false });
      await tick();
      return id;
    }

    it('sends the saved password when the tunnel goes to the bound SSH server', async () => {
      const id = await askThrough('alice@gw:2222');
      expect(harness.host.ofOp('password')).toEqual([
        { op: 'password', sessionId: id, requestId: 'r1', password: SECRET },
      ]);
      expect(harness.eventsOn('vnc:prompt')).toEqual([]);
    });

    it('matches a bracketed IPv6 label', async () => {
      await askThrough('alice@[fd00::1]:22', 'fd00::1', 22);
      expect(harness.host.ofOp('password')).toHaveLength(1);
    });

    it.each([
      ['another host', 'alice@other:2222'],
      ['another port', 'alice@gw:22'],
      ['an unreadable label', 'gw'],
      ['no label', null],
    ])('prompts without saving through %s', async (_what, label) => {
      await askThrough(label);
      expect(harness.host.ofOp('password')).toEqual([]);
      const prompts = harness.eventsOn('vnc:prompt');
      expect(prompts).toHaveLength(1);
      expect(prompts[0]?.prompt.canSave).toBe(false);
    });
  });

  it('cancel posts a null password', async () => {
    harness = new Harness();
    const id = await connectQuick();
    harness.host.emit({ type: 'ask', sessionId: id, requestId: 'r1', retry: false });
    await tick();
    const [prompt] = harness.eventsOn('vnc:prompt', 1);
    await harness.invoke('vnc:answer', {
      sessionId: id,
      promptId: prompt?.promptId ?? '',
      answer: { kind: 'cancel' },
    });
    expect(harness.host.ofOp('password')).toEqual([
      { op: 'password', sessionId: id, requestId: 'r1', password: null },
    ]);
  });

  it('only the owning window answers, and errors never carry the password', async () => {
    harness = new Harness();
    const id = await connectQuick();
    harness.host.emit({ type: 'ask', sessionId: id, requestId: 'r1', retry: false });
    await tick();
    const [prompt] = harness.eventsOn('vnc:prompt', 1);
    const error = await harness
      .invoke(
        'vnc:answer',
        {
          sessionId: id,
          promptId: prompt?.promptId ?? '',
          answer: { kind: 'secret', value: SECRET, save: false },
        },
        2,
      )
      .catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(Error);
    expect(String((error as Error).message)).not.toContain(SECRET);
    expect(String((error as Error).stack)).not.toContain(SECRET);
    expect(harness.host.ofOp('password')).toEqual([]);
  });
});

describe('refused passwords', () => {
  /** Opens a profile session and answers the bridge's first ask. */
  async function sessionAsking(requestId: string): Promise<string> {
    const id = await connectProfile();
    harness.host.emit({ type: 'ask', sessionId: id, requestId, retry: false });
    await tick();
    return id;
  }

  async function typeAnswer(id: string, value: string, save: boolean): Promise<void> {
    const prompt = harness.eventsOn('vnc:prompt').at(-1);
    await harness.invoke('vnc:answer', {
      sessionId: id,
      promptId: prompt?.promptId ?? '',
      answer: { kind: 'secret', value, save },
    });
  }

  async function savedProfile(): Promise<void> {
    harness = new Harness();
    await harness.invoke('vnc:profiles:save', { profile: profile(), password: SECRET });
  }

  it('prompts with retry after a saved password was refused, on every new session', async () => {
    await savedProfile();
    const first = await sessionAsking('r1');
    expect(harness.host.ofOp('password')).toHaveLength(1);
    harness.host.emit({ type: 'closed', sessionId: first, reason: 'auth-failed' });

    const second = await sessionAsking('r2');
    expect(harness.host.ofOp('password')).toHaveLength(1);
    expect(harness.eventsOn('vnc:prompt').at(-1)?.prompt).toMatchObject({ retry: true });
    await harness.invoke('vnc:disconnect', { sessionId: second });

    await sessionAsking('r3');
    expect(harness.host.ofOp('password')).toHaveLength(1);
    expect(harness.eventsOn('vnc:prompt')).toHaveLength(2);
  });

  it('prompts with retry after a typed password was refused', async () => {
    harness = new Harness();
    await harness.invoke('vnc:profiles:save', { profile: profile() });
    const first = await sessionAsking('r1');
    await typeAnswer(first, 'wrong', false);
    harness.host.emit({ type: 'closed', sessionId: first, reason: 'auth-failed' });
    await sessionAsking('r2');
    expect(harness.eventsOn('vnc:prompt').at(-1)?.prompt.retry).toBe(true);
  });

  it('a typed password that works clears the mark, saved or not', async () => {
    await savedProfile();
    const first = await sessionAsking('r1');
    harness.host.emit({ type: 'closed', sessionId: first, reason: 'auth-failed' });
    const second = await sessionAsking('r2');
    await typeAnswer(second, 'typed', false);
    harness.host.emit({ type: 'passwordOk', sessionId: second, requestId: 'r2' });
    await tick();

    const third = await sessionAsking('r3');
    expect(harness.host.ofOp('password').at(-1)).toEqual({
      op: 'password',
      sessionId: third,
      requestId: 'r3',
      password: SECRET,
    });
  });

  it.each([
    ['a new password', { password: 'new' }],
    ['a deleted password', { password: null }],
  ])('saving %s clears the mark', async (_what, change) => {
    await savedProfile();
    const first = await sessionAsking('r1');
    harness.host.emit({ type: 'closed', sessionId: first, reason: 'auth-failed' });
    await harness.invoke('vnc:profiles:save', { profile: profile(), ...change });
    await sessionAsking('r2');
    if (change.password === null) {
      expect(harness.eventsOn('vnc:prompt').at(-1)?.prompt.retry).toBe(false);
    } else {
      expect(harness.host.ofOp('password').at(-1)?.password).toBe('new');
    }
  });

  it('deleting the profile clears the mark', async () => {
    await savedProfile();
    const first = await sessionAsking('r1');
    harness.host.emit({ type: 'closed', sessionId: first, reason: 'auth-failed' });
    await harness.invoke('vnc:profiles:delete', { profileId: 'p1' });
    await harness.invoke('vnc:profiles:save', { profile: profile(), password: SECRET });
    await sessionAsking('r2');
    expect(harness.host.ofOp('password')).toHaveLength(2);
  });

  it('other close reasons leave no mark', async () => {
    await savedProfile();
    const first = await sessionAsking('r1');
    harness.host.emit({ type: 'closed', sessionId: first, reason: 'lost' });
    await sessionAsking('r2');
    expect(harness.host.ofOp('password')).toHaveLength(2);
  });
});

describe('vnc:attach', () => {
  it('moves a signed-in SSH session with a new port and adopts the SSH connection', async () => {
    harness = new Harness();
    harness.host.readySsh.add('c1@1');
    const { sessionId: id } = await harness.invoke('vnc:connect', {
      target: { host: '127.0.0.1', port: 5900, route: SSH },
      tunnel: { sshConnectionId: 'c1' },
    });
    harness.host.emit({ type: 'status', sessionId: id, state: 'ready' });
    const result = await harness.invoke('vnc:attach', { sessionId: id }, 2);
    expect(result).toEqual({
      state: 'ready',
      options: { viewOnly: true, clipboardToServer: false },
      pendingPrompt: null,
    });
    expect(harness.host.adopted).toEqual(['c1@2']);
    expect(harness.ports.map((sent) => sent.windowId)).toEqual([1, 2]);
    expect(harness.host.ofOp('attach')).toHaveLength(2);
    expect(harness.host.posted.at(-1)?.ports).toEqual([harness.channels[1]?.port1]);
    // The old window no longer controls it.
    await expect(
      harness.invoke(
        'vnc:options',
        { sessionId: id, options: { viewOnly: false, clipboardToServer: false } },
        1,
      ),
    ).rejects.toThrow('another window');
  });

  it('re-sends a pending prompt to the new window', async () => {
    harness = new Harness();
    const id = await connectQuick();
    harness.host.emit({ type: 'ask', sessionId: id, requestId: 'r1', retry: false });
    await tick();
    const result = await harness.invoke('vnc:attach', { sessionId: id }, 2);
    expect(result?.state).toBe('connecting');
    expect(result?.pendingPrompt?.prompt.kind).toBe('password');
    expect(harness.eventsOn('vnc:prompt', 2)).toHaveLength(1);
    expect(harness.ports).toEqual([]);
    // The port goes to the new window once signed in.
    harness.host.emit({ type: 'status', sessionId: id, state: 'ready' });
    expect(harness.ports.map((sent) => sent.windowId)).toEqual([2]);
  });

  it('closes the session when the SSH connection cannot be adopted', async () => {
    harness = new Harness();
    harness.host.readySsh.add('c1@1');
    const { sessionId: id } = await harness.invoke('vnc:connect', {
      target: { host: '127.0.0.1', port: 5900, route: SSH },
      tunnel: { sshConnectionId: 'c1' },
    });
    harness.host.goneSsh.add('c1');
    expect(await harness.invoke('vnc:attach', { sessionId: id }, 2)).toBeNull();
    expect(harness.host.ofOp('close')).toEqual([{ op: 'close', sessionId: id }]);
    expect(harness.host.closedSsh).toEqual(['c1']);
  });

  it('returns null for an unknown session', async () => {
    harness = new Harness();
    expect(await harness.invoke('vnc:attach', { sessionId: 'nope' })).toBeNull();
  });
});

describe('options and disconnect', () => {
  it('only the owning window changes options', async () => {
    harness = new Harness();
    const id = await connectQuick();
    const options = { viewOnly: false, clipboardToServer: true };
    await expect(harness.invoke('vnc:options', { sessionId: id, options }, 2)).rejects.toThrow(
      'another window',
    );
    await expect(harness.invoke('vnc:options', { sessionId: 'nope', options })).rejects.toThrow(
      'Unknown',
    );
    await harness.invoke('vnc:options', { sessionId: id, options });
    expect(harness.host.ofOp('options')).toEqual([{ op: 'options', sessionId: id, options }]);
    expect((await harness.invoke('vnc:attach', { sessionId: id }))?.options).toEqual(options);
  });

  it('only the owning window disconnects, which also ends the SSH connection', async () => {
    harness = new Harness();
    harness.host.readySsh.add('c1@1');
    const { sessionId: id } = await harness.invoke('vnc:connect', {
      target: { host: '127.0.0.1', port: 5900, route: SSH },
      tunnel: { sshConnectionId: 'c1' },
    });
    await expect(harness.invoke('vnc:disconnect', { sessionId: id }, 2)).rejects.toThrow(
      'another window',
    );
    await harness.invoke('vnc:disconnect', { sessionId: id });
    expect(harness.host.ofOp('close')).toEqual([{ op: 'close', sessionId: id }]);
    expect(harness.host.closedSsh).toEqual(['c1']);
    expect(harness.eventsOn('vnc:status', 1)).toEqual([
      { sessionId: id, state: 'closed', reason: 'closed' },
    ]);
    await harness.invoke('vnc:disconnect', { sessionId: id });
    expect(harness.eventsOn('vnc:status')).toHaveLength(1);
    expect(await harness.invoke('vnc:attach', { sessionId: id })).toBeNull();
  });

  it('a direct session never closes an SSH connection', async () => {
    harness = new Harness();
    const id = await connectQuick();
    await harness.invoke('vnc:disconnect', { sessionId: id });
    expect(harness.host.closedSsh).toEqual([]);
  });
});

describe('cleanup', () => {
  async function sshSession(): Promise<string> {
    harness.host.readySsh.add('c1@1');
    const { sessionId } = await harness.invoke('vnc:connect', {
      target: { host: '127.0.0.1', port: 5900, route: SSH },
      tunnel: { sshConnectionId: 'c1' },
    });
    return sessionId;
  }

  it('reports a closed event, closes the SSH connection and forgets the session', async () => {
    harness = new Harness();
    const id = await sshSession();
    harness.host.emit({ type: 'closed', sessionId: id, reason: 'auth-failed', message: 'Refused' });
    expect(harness.eventsOn('vnc:status', 1)).toEqual([
      { sessionId: id, state: 'error', reason: 'auth-failed', message: 'Refused' },
    ]);
    expect(harness.host.closedSsh).toEqual(['c1']);
    harness.host.emit({ type: 'closed', sessionId: id, reason: 'closed' });
    expect(harness.eventsOn('vnc:status')).toHaveLength(1);
    expect(await harness.invoke('vnc:attach', { sessionId: id })).toBeNull();
  });

  it('a closed reason reports state closed', async () => {
    harness = new Harness();
    const id = await connectQuick();
    harness.host.emit({ type: 'closed', sessionId: id, reason: 'closed' });
    expect(harness.eventsOn('vnc:status')).toEqual([
      { sessionId: id, state: 'closed', reason: 'closed' },
    ]);
  });

  it('a remote-host crash ends every session as lost', async () => {
    harness = new Harness();
    const a = await connectQuick(1);
    const b = await connectQuick(2);
    harness.host.crash();
    expect(harness.eventsOn('vnc:status')).toEqual([
      { sessionId: a, state: 'error', reason: 'lost' },
      { sessionId: b, state: 'error', reason: 'lost' },
    ]);
    expect(await harness.invoke('vnc:attach', { sessionId: a })).toBeNull();
  });

  it('an ended SSH connection ends the sessions through it, once', async () => {
    harness = new Harness();
    const id = await sshSession();
    const direct = await connectQuick();
    harness.host.sshClosed('c1');
    expect(harness.eventsOn('vnc:status')).toEqual([
      { sessionId: id, state: 'error', reason: 'lost' },
    ]);
    expect(harness.host.ofOp('close')).toEqual([{ op: 'close', sessionId: id }]);
    harness.host.emit({ type: 'closed', sessionId: id, reason: 'lost' });
    harness.host.sshClosed('c1');
    expect(harness.eventsOn('vnc:status')).toHaveLength(1);
    expect(await harness.invoke('vnc:attach', { sessionId: direct })).not.toBeNull();
  });

  it('a closed window ends its sessions after the grace period', async () => {
    vi.useFakeTimers();
    harness = new Harness({ detachGraceMs: 1000 });
    const id = await sshSession();
    harness.closeWindow(1);
    vi.advanceTimersByTime(999);
    expect(harness.host.ofOp('close')).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(harness.host.ofOp('close')).toEqual([{ op: 'close', sessionId: id }]);
    expect(harness.host.closedSsh).toEqual(['c1']);
  });

  it('a session attached to another window within the grace period lives on', async () => {
    vi.useFakeTimers();
    harness = new Harness({ detachGraceMs: 1000 });
    const id = await connectQuick(1);
    harness.closeWindow(1);
    await harness.invoke('vnc:attach', { sessionId: id }, 2);
    vi.advanceTimersByTime(2000);
    expect(harness.host.ofOp('close')).toEqual([]);
    await harness.invoke('vnc:disconnect', { sessionId: id }, 2);
  });
});

describe('clipboard', () => {
  const sending = { viewOnly: false, clipboardToServer: true };

  it('reads only for the owning window with clipboard sending on and view-only off', async () => {
    harness = new Harness();
    harness.clipboardText = 'copied';
    const id = await connectQuick();
    expect(await harness.invoke('vnc:clipboard:read', { sessionId: id })).toEqual({ text: null });
    await harness.invoke('vnc:options', {
      sessionId: id,
      options: { viewOnly: true, clipboardToServer: true },
    });
    expect(await harness.invoke('vnc:clipboard:read', { sessionId: id })).toEqual({ text: null });
    await harness.invoke('vnc:options', { sessionId: id, options: sending });
    expect(await harness.invoke('vnc:clipboard:read', { sessionId: id })).toEqual({
      text: 'copied',
    });
    expect(await harness.invoke('vnc:clipboard:read', { sessionId: id }, 2)).toEqual({
      text: null,
    });
    expect(await harness.invoke('vnc:clipboard:read', { sessionId: 'nope' })).toEqual({
      text: null,
    });
  });

  it('reads null for an empty clipboard or text over the cap', async () => {
    harness = new Harness();
    const id = await connectQuick();
    await harness.invoke('vnc:options', { sessionId: id, options: sending });
    harness.clipboardText = '';
    expect(await harness.invoke('vnc:clipboard:read', { sessionId: id })).toEqual({ text: null });
    harness.clipboardText = 'x'.repeat(VNC_CLIPBOARD_MAX + 1);
    expect(await harness.invoke('vnc:clipboard:read', { sessionId: id })).toEqual({ text: null });
    harness.clipboardText = 'x'.repeat(VNC_CLIPBOARD_MAX);
    expect((await harness.invoke('vnc:clipboard:read', { sessionId: id })).text).toHaveLength(
      VNC_CLIPBOARD_MAX,
    );
  });

  it('writes only for the owning window', async () => {
    harness = new Harness();
    const id = await connectQuick();
    await expect(
      harness.invoke('vnc:clipboard:write', { sessionId: id, text: 'evil' }, 2),
    ).rejects.toThrow('another window');
    await expect(
      harness.invoke('vnc:clipboard:write', { sessionId: 'nope', text: 'evil' }),
    ).rejects.toThrow('Unknown');
    expect(harness.clipboardText).toBe('');
    await harness.invoke('vnc:clipboard:write', { sessionId: id, text: 'from server' });
    expect(harness.clipboardText).toBe('from server');
  });
});
