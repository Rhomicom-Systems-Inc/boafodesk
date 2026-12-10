import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { isUserFacingError, type TransferSite } from '@boafodesk/contracts';
import type { EngineRequest, PeerCertificate } from '../engine/protocol';
import { Harness, tick, type FakeEngine } from './test-support';
import { CERTIFICATES_FILE } from './transfer-main';

const site = (extra: Partial<TransferSite> = {}): TransferSite => ({
  id: 'site1',
  name: 'Work',
  folder: '',
  host: 'ftp.example.com',
  security: 'explicit',
  username: 'alice',
  hasPassword: false,
  ...extra,
});

const selfSigned: PeerCertificate = {
  fingerprint: 'AA:BB:CC',
  subject: 'CN=ftp.example.com',
  issuer: 'CN=ftp.example.com',
  validFrom: 'Jan 1 00:00:00 2026 GMT',
  validTo: 'Jan 1 00:00:00 2027 GMT',
  authorizationError: 'DEPTH_ZERO_SELF_SIGNED_CERT',
  hostnameError: null,
};

/** An engine that accepts the password "right" and refuses any other. */
function loginScript(certificate?: PeerCertificate) {
  return (request: EngineRequest, engine: FakeEngine): void => {
    if (request.type === 'ftpConnect') {
      const { connectionId, plan } = request;
      engine.emit({ type: 'ftpStatus', connectionId, state: 'connecting' });
      if (certificate) {
        engine.emit({
          type: 'certificate',
          requestId: `cert-${connectionId}`,
          connectionId,
          certificate,
        });
        return;
      }
      if (plan.password === 'right' || plan.username === 'anonymous') {
        engine.emit({ type: 'ftpStatus', connectionId, state: 'ready' });
      } else {
        engine.emit({
          type: 'ftpClosed',
          connectionId,
          reason: 'auth',
          error: '530 Login incorrect',
        });
      }
    }
    if (request.type === 'certificateReply') {
      const connectionId = request.requestId.replace(/^cert-/, '');
      if (request.accept) engine.emit({ type: 'ftpStatus', connectionId, state: 'ready' });
      else engine.emit({ type: 'ftpClosed', connectionId, reason: 'certificate' });
    }
  };
}

let harness: Harness;
afterEach(async () => {
  await harness?.dispose();
});

async function saveSite(extra: Partial<TransferSite> = {}, password?: string): Promise<void> {
  await harness.invoke('transfer:sites:save', {
    site: site(extra),
    ...(password !== undefined ? { password } : {}),
  });
}

describe('ftp:connect', () => {
  it('uses the saved password and default ports, and configures the engine first', async () => {
    harness = new Harness();
    harness.engine.script = loginScript();
    await saveSite({ security: 'implicit' }, 'right');
    const { connectionId, title } = await harness.invoke('ftp:connect', {
      target: { siteId: 'site1' },
    });
    expect(title).toBe('Work');
    await harness.waitFor('ftp:status', (s) => s.state === 'ready');
    const [first, second, third] = harness.engine.received;
    expect(first?.type).toBe('configure');
    expect(second?.type).toBe('queueSnapshot');
    expect(third).toMatchObject({
      type: 'ftpConnect',
      connectionId,
      plan: {
        port: 990,
        username: 'alice',
        password: 'right',
        server: 'alice@ftp.example.com:990 (FTPS)',
        maxConnections: 2,
      },
    });
    expect(harness.eventsOn('ftp:prompt')).toHaveLength(0);
  });

  it('tells the user when the saved site is gone', async () => {
    harness = new Harness();
    const failure: unknown = await harness
      .invoke('ftp:connect', { target: { siteId: 'missing' } })
      .catch((error: unknown) => error);
    expect(isUserFacingError(failure) && failure.message).toBe('This FTP site no longer exists.');
  });

  it('logs in anonymously without a prompt', async () => {
    harness = new Harness();
    harness.engine.script = loginScript();
    await harness.invoke('ftp:connect', {
      target: { host: 'ftp.example.com', security: 'none' },
    });
    await harness.waitFor('ftp:status', (s) => s.state === 'ready');
    const [connect] = harness.engine.ofType('ftpConnect');
    expect(connect?.plan).toMatchObject({ username: 'anonymous', port: 21 });
    expect(harness.eventsOn('ftp:prompt')).toHaveLength(0);
  });

  it('asks again after a refused password and saves it only after the login worked', async () => {
    harness = new Harness();
    harness.engine.script = loginScript();
    await saveSite();
    const { connectionId } = await harness.invoke('ftp:connect', { target: { siteId: 'site1' } });
    const first = await harness.waitFor('ftp:prompt');
    expect(first.prompt).toEqual({
      kind: 'password',
      server: 'alice@ftp.example.com:21',
      canSave: true,
    });
    await harness.invoke('ftp:answer', {
      connectionId,
      promptId: first.promptId,
      answer: { kind: 'secret', value: 'wrong', save: true },
    });
    const second = await harness.waitFor('ftp:prompt', (p) => p.promptId !== first.promptId);
    expect(harness.secrets.values.size).toBe(0);
    // The last status before the second prompt still says why the password is asked again.
    expect(harness.eventsOn('ftp:status').at(-1)).toMatchObject({
      state: 'authenticating',
      message: '530 Login incorrect',
    });
    await harness.invoke('ftp:answer', {
      connectionId,
      promptId: second.promptId,
      answer: { kind: 'secret', value: 'right', save: true },
    });
    await harness.waitFor('ftp:status', (s) => s.state === 'ready');
    await harness.waitFor(
      'transfer:sitesChanged',
      () => harness.eventsOn('transfer:sitesChanged').length >= 2,
    );
    expect(harness.secrets.values.get('transfer:site1:password')).toBe('right');
    const [saved] = await harness.invoke('transfer:sites:list', undefined);
    expect(saved?.hasPassword).toBe(true);
  });

  it('does not save a typed password the user did not ask to save', async () => {
    harness = new Harness();
    harness.engine.script = loginScript();
    await saveSite();
    const { connectionId } = await harness.invoke('ftp:connect', { target: { siteId: 'site1' } });
    const prompt = await harness.waitFor('ftp:prompt');
    await harness.invoke('ftp:answer', {
      connectionId,
      promptId: prompt.promptId,
      answer: { kind: 'secret', value: 'right', save: false },
    });
    await harness.waitFor('ftp:status', (s) => s.state === 'ready');
    await tick();
    expect(harness.secrets.values.size).toBe(0);
  });

  it('offers no save for a quick connection', async () => {
    harness = new Harness();
    harness.engine.script = loginScript();
    await harness.invoke('ftp:connect', {
      target: { host: 'ftp.example.com', username: 'bob', security: 'explicit' },
    });
    const prompt = await harness.waitFor('ftp:prompt');
    expect(prompt.prompt).toMatchObject({ kind: 'password', canSave: false });
  });

  it('gives up after three refused passwords', async () => {
    harness = new Harness();
    harness.engine.script = loginScript();
    await saveSite({}, 'stale');
    const { connectionId } = await harness.invoke('ftp:connect', { target: { siteId: 'site1' } });
    for (let round = 0; round < 2; round += 1) {
      const answered = new Set(harness.eventsOn('ftp:prompt').map((p) => p.promptId));
      const prompt = await harness.waitFor('ftp:prompt', (p) => !answered.has(p.promptId));
      await harness.invoke('ftp:answer', {
        connectionId,
        promptId: prompt.promptId,
        answer: { kind: 'secret', value: 'wrong', save: false },
      });
    }
    const failed = await harness.waitFor('ftp:status', (s) => s.state === 'error');
    expect(failed.message).toBe('530 Login incorrect');
    expect(harness.engine.ofType('ftpConnect')).toHaveLength(3);
    expect(harness.secrets.values.get('transfer:site1:password')).toBe('stale');
  });

  it('ends the attempt when the password prompt is cancelled', async () => {
    harness = new Harness();
    await saveSite();
    const { connectionId } = await harness.invoke('ftp:connect', { target: { siteId: 'site1' } });
    const prompt = await harness.waitFor('ftp:prompt');
    await expect(
      harness.invoke('ftp:answer', {
        connectionId,
        promptId: prompt.promptId,
        answer: { kind: 'certificate', accept: true },
      }),
    ).rejects.toThrow(/does not fit/);
    await harness.invoke('ftp:answer', {
      connectionId,
      promptId: prompt.promptId,
      answer: { kind: 'cancel' },
    });
    await harness.waitFor('ftp:status', (s) => s.state === 'closed');
    expect(harness.engine.ofType('ftpConnect')).toHaveLength(0);
    expect(await harness.invoke('ftp:attach', { connectionId })).toBeNull();
  });
});

describe('certificates on connect', () => {
  it('asks for an untrusted certificate, remembers it and then accepts it silently', async () => {
    harness = new Harness();
    harness.engine.script = loginScript(selfSigned);
    await saveSite({}, 'right');
    const { connectionId } = await harness.invoke('ftp:connect', { target: { siteId: 'site1' } });
    const prompt = await harness.waitFor('ftp:prompt');
    expect(prompt.prompt).toMatchObject({
      kind: 'certificate',
      certificate: {
        server: 'ftp.example.com:21',
        problems: ['untrusted'],
        fingerprint: 'AA:BB:CC',
      },
    });
    await harness.invoke('ftp:answer', {
      connectionId,
      promptId: prompt.promptId,
      answer: { kind: 'certificate', accept: true },
    });
    await harness.waitFor(
      'ftp:status',
      (s) => s.connectionId === connectionId && s.state === 'ready',
    );
    expect(harness.engine.ofType('certificateReply')).toEqual([
      { type: 'certificateReply', requestId: `cert-${connectionId}`, accept: true },
    ]);
    expect(readFileSync(join(harness.userData, CERTIFICATES_FILE), 'utf8')).toContain('AA:BB:CC');

    const again = await harness.invoke('ftp:connect', { target: { siteId: 'site1' } });
    await harness.waitFor(
      'ftp:status',
      (s) => s.connectionId === again.connectionId && s.state === 'ready',
    );
    expect(harness.eventsOn('ftp:prompt')).toHaveLength(1);
  });

  it('reports a changed certificate with the one accepted before', async () => {
    harness = new Harness();
    harness.engine.script = loginScript(selfSigned);
    await saveSite({}, 'right');
    const first = await harness.invoke('ftp:connect', { target: { siteId: 'site1' } });
    const prompt = await harness.waitFor('ftp:prompt');
    await harness.invoke('ftp:answer', {
      connectionId: first.connectionId,
      promptId: prompt.promptId,
      answer: { kind: 'certificate', accept: true },
    });
    await harness.waitFor('ftp:status', (s) => s.state === 'ready');
    harness.engine.script = loginScript({ ...selfSigned, fingerprint: 'DD:EE:FF' });
    const second = await harness.invoke('ftp:connect', { target: { siteId: 'site1' } });
    const changed = await harness.waitFor(
      'ftp:prompt',
      (p) => p.connectionId === second.connectionId,
    );
    expect(changed.prompt).toMatchObject({
      certificate: { problems: ['untrusted', 'changed'], knownFingerprint: 'AA:BB:CC' },
    });
    await harness.invoke('ftp:answer', {
      connectionId: second.connectionId,
      promptId: changed.promptId,
      answer: { kind: 'cancel' },
    });
    const failed = await harness.waitFor(
      'ftp:status',
      (s) => s.connectionId === second.connectionId && s.state === 'error',
    );
    expect(failed.message).toMatch(/certificate/);
    expect(harness.engine.ofType('certificateReply').at(-1)?.accept).toBe(false);
  });

  it('accepts a certificate without problems silently', async () => {
    harness = new Harness();
    harness.engine.script = loginScript({ ...selfSigned, authorizationError: null });
    await saveSite({}, 'right');
    await harness.invoke('ftp:connect', { target: { siteId: 'site1' } });
    await harness.waitFor('ftp:status', (s) => s.state === 'ready');
    expect(harness.eventsOn('ftp:prompt')).toHaveLength(0);
  });
});

describe('ownership, moves and crashes', () => {
  it('lets another window attach, with the pending prompt', async () => {
    harness = new Harness();
    await saveSite();
    const { connectionId } = await harness.invoke('ftp:connect', { target: { siteId: 'site1' } });
    const prompt = await harness.waitFor('ftp:prompt');
    const attached = await harness.invoke('ftp:attach', { connectionId }, 2);
    expect(attached).toEqual({
      state: 'authenticating',
      title: 'Work',
      pendingPrompt: { promptId: prompt.promptId, prompt: prompt.prompt },
    });
    await expect(harness.invoke('ftp:disconnect', { connectionId }, 1)).rejects.toThrow(
      /another window/,
    );
    await harness.invoke('ftp:disconnect', { connectionId }, 2);
    expect(await harness.invoke('ftp:attach', { connectionId }, 2)).toBeNull();
  });

  it('ends connections of a closed window unless another window attaches in time', async () => {
    harness = new Harness({ detachGraceMs: 20 });
    harness.engine.script = loginScript();
    await saveSite({}, 'right');
    const kept = await harness.invoke('ftp:connect', { target: { siteId: 'site1' } });
    const dropped = await harness.invoke('ftp:connect', { target: { siteId: 'site1' } });
    await harness.waitFor(
      'ftp:status',
      (s) => s.connectionId === dropped.connectionId && s.state === 'ready',
    );
    harness.closeWindow(1);
    await harness.invoke('ftp:attach', { connectionId: kept.connectionId }, 2);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(harness.engine.ofType('ftpDisconnect').map((r) => r.connectionId)).toEqual([
      dropped.connectionId,
    ]);
    expect(
      await harness.invoke('ftp:attach', { connectionId: kept.connectionId }, 2),
    ).not.toBeNull();
  });

  it('marks every FTP connection closed when the process crashes', async () => {
    harness = new Harness();
    harness.engine.script = loginScript();
    await saveSite({}, 'right');
    const { connectionId } = await harness.invoke('ftp:connect', { target: { siteId: 'site1' } });
    await harness.waitFor('ftp:status', (s) => s.state === 'ready');
    harness.engine.crash();
    const status = await harness.waitFor('ftp:status', (s) => s.state === 'error');
    expect(status.message).toMatch(/stopped unexpectedly/);
    expect(await harness.invoke('ftp:attach', { connectionId })).toBeNull();
    // The restarted engine is configured again before anything else.
    await harness.invoke('transfer:queue:list', undefined);
    expect(harness.engine.received.slice(-2).map((r) => r.type)).toEqual([
      'configure',
      'queueSnapshot',
    ]);
  });
});
