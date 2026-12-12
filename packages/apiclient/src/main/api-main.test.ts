import { readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  eventChannels,
  invokeChannels,
  type ApiRequestTemplate,
  type ApiScope,
  type ApiSpecView,
  type EventChannel,
  type EventPayload,
  type InvokeChannel,
  type InvokeRequest,
  type InvokeResponse,
  type MainRegistry,
} from '@boafodesk/contracts';
import { describe, expect, it } from 'vitest';
import type { ResolvedRequest, SpoolTarget } from '../shared/api-host-protocol';
import type { SpecHostRequest } from '../shared/spec-host-protocol';
import { registerApiClientMain, type ConfirmPrompt } from './api-main';
import type { ApiHostLink, FetchOutcome, RequestOutcome } from './api-host-client';
import {
  FakeProcess,
  FakeTimers,
  FakeVault,
  response,
  settle,
  tempDir,
  template,
} from './test-support';

const SECRET = 'S3cr3t/Value+42';
const TAB = 'tab-1';
const scratch: ApiScope = { kind: 'scratch', tabId: TAB };
const scratchKey = (name: string): string => `api:scratch:${TAB}:${name}`;

class FakeApiHost implements ApiHostLink {
  readonly requests: { requestId: string; request: ResolvedRequest; spool: SpoolTarget }[] = [];
  readonly fetches: { url: string; allowedOrigins: readonly string[] }[] = [];
  readonly cancelled: string[] = [];
  stopped = false;
  answer: (request: ResolvedRequest, spool: SpoolTarget) => Promise<RequestOutcome> = async () => ({
    ok: true,
    response: response(),
  });
  fetchAnswer: (url: string) => FetchOutcome = (url) => ({
    ok: true,
    text: 'openapi: 3.0.0',
    finalUrl: url,
    contentType: null,
  });
  request(
    requestId: string,
    request: ResolvedRequest,
    spool: SpoolTarget,
  ): Promise<RequestOutcome> {
    this.requests.push({ requestId, request, spool });
    return this.answer(request, spool);
  }
  cancelRequest(requestId: string): void {
    this.cancelled.push(requestId);
  }
  async fetch(_id: string, url: string, allowedOrigins: readonly string[]): Promise<FetchOutcome> {
    this.fetches.push({ url, allowedOrigins });
    return this.fetchAnswer(url);
  }
  cancelFetch(): void {}
  async stop(): Promise<void> {
    this.stopped = true;
  }
}

const specView: ApiSpecView = {
  format: 'openapi-3.0',
  title: 'Pets',
  apiVersion: '1',
  description: null,
  servers: [],
  tags: [],
  warnings: [],
  remote: false,
  truncated: false,
};

class Harness {
  readonly vault = new FakeVault();
  readonly host = new FakeApiHost();
  readonly timers = new FakeTimers();
  readonly specHosts: FakeProcess<SpecHostRequest>[] = [];
  readonly prompts: ConfirmPrompt[] = [];
  readonly events: { windowId: number; channel: EventChannel; payload: unknown }[] = [];
  confirmAnswer = true;
  folder: string | null = null;
  specFile: string | null = null;
  savePath: string | null = null;
  sessionsRenewed = 0;
  readonly main: ReturnType<typeof registerApiClientMain>;
  private readonly handlers = new Map<
    string,
    (request: unknown, sender: { windowId: number }) => unknown
  >();
  private ids = 0;

  constructor(readonly dataDir: string) {
    const registry: MainRegistry = {
      handle: (channel, handler) => {
        this.handlers.set(channel, handler as never);
      },
      send: (windowId, channel, payload) => {
        this.events.push({ windowId, channel, payload: eventChannels[channel].parse(payload) });
      },
      sendPort: () => false,
      registerSetting: () => undefined,
      registerMigrations: () => undefined,
      onReady: () => undefined,
      onShutdown: () => undefined,
      provide: () => undefined,
      service: ((name: string) => {
        if (name === 'secrets') return this.vault;
        throw new Error(`No service ${name}`);
      }) as MainRegistry['service'],
    };
    this.main = registerApiClientMain(registry, {
      createApiHost: () => this.host,
      forkSpecHost: () => {
        const child = new FakeProcess<SpecHostRequest>((message, self) => {
          if (message.type === 'parse') {
            queueMicrotask(() => self.emit({ type: 'done', jobId: message.jobId, spec: specView }));
          }
        });
        this.specHosts.push(child);
        return child;
      },
      windowIds: () => [1, 2],
      confirm: async (_windowId, prompt) => {
        this.prompts.push(prompt);
        return this.confirmAnswer;
      },
      pickFolder: async () => this.folder,
      pickSpecFile: async () => this.specFile,
      saveAsPath: async () => this.savePath,
      renewSession: () => {
        this.sessionsRenewed += 1;
      },
      dataDir,
      timers: this.timers,
      now: () => 1_700_000_000_000,
      newId: () => `00000000-0000-4000-8000-${String((this.ids += 1)).padStart(12, '0')}`,
    });
  }

  static async create(): Promise<Harness> {
    const harness = new Harness(await tempDir());
    await harness.main.startup();
    return harness;
  }

  async invoke<C extends InvokeChannel>(
    channel: C,
    request: InvokeRequest<C>,
    windowId = 1,
  ): Promise<InvokeResponse<C>> {
    const handler = this.handlers.get(channel);
    if (!handler) throw new Error(`No handler for ${channel}`);
    const result = await handler(invokeChannels[channel].request.parse(request), { windowId });
    return invokeChannels[channel].response.parse(result) as InvokeResponse<C>;
  }

  send(change: Partial<ApiRequestTemplate>, scope: ApiScope = scratch, requestId = 'r1') {
    return this.invoke('api:request:send', {
      requestId,
      tabId: TAB,
      template: template(change),
      scope,
    });
  }

  eventsOn<C extends EventChannel>(channel: C): EventPayload<C>[] {
    return this.events
      .filter((event) => event.channel === channel)
      .map((event) => event.payload as EventPayload<C>);
  }
}

const bearer: Partial<ApiRequestTemplate> = { auth: { kind: 'bearer', tokenSecret: 'token' } };

describe('origin binding', () => {
  it('asks before a secret goes to a new origin and stops on no', async () => {
    const h = await Harness.create();
    h.vault.put(scratchKey('token'), SECRET);
    h.confirmAnswer = false;
    const result = await h.send(bearer);
    expect(result).toEqual({
      ok: false,
      error: {
        code: 'secret-origin-denied',
        secretName: 'token',
        origin: 'https://api.example.com',
      },
    });
    expect(h.prompts).toHaveLength(1);
    expect(h.prompts[0]!.message).toContain('"token"');
    expect(h.prompts[0]!.message).toContain('api.example.com');
    expect(h.prompts[0]!.message + h.prompts[0]!.detail).not.toContain(SECRET);
    expect(h.host.requests).toHaveLength(0);
    expect(h.vault.origins(scratchKey('token'))).toEqual([]);
  });

  it('remembers yes for that origin only', async () => {
    const h = await Harness.create();
    h.vault.put(scratchKey('token'), SECRET);
    expect(await h.send(bearer)).toMatchObject({ ok: true });
    expect(h.vault.origins(scratchKey('token'))).toEqual(['https://api.example.com']);
    expect(h.host.requests[0]!.request.headers).toEqual([
      { name: 'Authorization', value: `Bearer ${SECRET}`, secret: true },
    ]);

    await h.send(bearer, scratch, 'r2');
    expect(h.prompts).toHaveLength(1);

    h.confirmAnswer = false;
    const other = await h.send(
      { ...bearer, url: 'https://api.example.com:8443/items' },
      scratch,
      'r3',
    );
    expect(other).toMatchObject({ ok: false, error: { code: 'secret-origin-denied' } });
    expect(h.prompts).toHaveLength(2);
    expect(h.host.requests).toHaveLength(2);
  });

  it('binds secrets in the URL, headers and body too', async () => {
    const h = await Harness.create();
    h.vault.put(scratchKey('key'), SECRET, ['https://other.test']);
    h.confirmAnswer = false;
    for (const change of [
      { url: 'https://api.example.com/items?k={{secret:key}}' },
      { headers: [{ name: 'X-Key', value: '{{secret:key}}', enabled: true }] },
      {
        method: 'POST' as const,
        body: { kind: 'raw' as const, text: '{{secret:key}}', contentType: '' },
      },
    ]) {
      expect(await h.send(change)).toMatchObject({
        ok: false,
        error: { code: 'secret-origin-denied', secretName: 'key' },
      });
    }
    expect(h.host.requests).toHaveLength(0);
  });

  it('fails before sending when a secret is missing or the vault is locked', async () => {
    const h = await Harness.create();
    expect(await h.send(bearer)).toEqual({
      ok: false,
      error: { code: 'unresolved-variable', name: 'token', secret: true, vaultLocked: false },
    });
    h.vault.put(scratchKey('token'), SECRET);
    h.vault.locked = true;
    expect(await h.send(bearer)).toMatchObject({ error: { vaultLocked: true } });
    expect(h.host.requests).toHaveLength(0);
    expect(h.prompts).toHaveLength(0);
  });
});

describe('redaction', () => {
  it('removes secrets from the final URL, redirects and errors main returns', async () => {
    const h = await Harness.create();
    h.vault.put(scratchKey('key'), SECRET, ['https://api.example.com']);
    const encoded = encodeURIComponent(SECRET);
    h.host.answer = async (request) => ({
      ok: true,
      response: response({
        finalUrl: request.url,
        redirects: [{ status: 302, url: `https://api.example.com/a?k=${encoded}` }],
        headers: [{ name: 'X-Echo', value: SECRET }],
        body: { kind: 'text', text: SECRET },
      }),
    });
    const result = await h.send({ url: 'https://api.example.com/items?k={{secret:key}}' });
    expect(h.host.requests[0]!.request.url).toBe(`https://api.example.com/items?k=${SECRET}`);
    if (!result.ok) throw new Error('expected a response');
    expect(result.response.finalUrl).toBe('https://api.example.com/items?k=<secret:key>');
    expect(result.response.redirects[0]!.url).toBe('https://api.example.com/a?k=<secret:key>');
    // Bodies and response headers are the server's and stay as they are.
    expect(result.response.body).toEqual({ kind: 'text', text: SECRET });

    h.host.answer = async () => ({
      ok: false,
      error: { code: 'network', message: `connect failed for ${SECRET} and ${encoded}` },
    });
    const failed = await h.send(
      { url: 'https://api.example.com/items?k={{secret:key}}' },
      scratch,
      'r2',
    );
    expect(failed).toEqual({
      ok: false,
      error: { code: 'network', message: 'connect failed for <secret:key> and <secret:key>' },
    });
  });

  it('removes the Basic auth header value from errors', async () => {
    const h = await Harness.create();
    h.vault.put(scratchKey('pw'), SECRET, ['https://api.example.com']);
    const basic = Buffer.from(`alice:${SECRET}`).toString('base64');
    h.host.answer = async () => ({
      ok: false,
      error: { code: 'network', message: `sent Basic ${basic}` },
    });
    const result = await h.send({
      auth: { kind: 'basic', username: 'alice', passwordSecret: 'pw' },
    });
    expect(result).toEqual({
      ok: false,
      error: { code: 'network', message: 'sent Basic <secret:pw>' },
    });
  });

  it('never returns secret values over IPC', async () => {
    const h = await Harness.create();
    h.vault.put(scratchKey('token'), SECRET, ['https://api.example.com']);
    await h.send(bearer);
    const outputs = [
      await h.invoke('api:secret:list', { scope: scratch }),
      await h.invoke('api:history:list', undefined),
      await h.invoke('api:curl', { template: template(bearer), scope: scratch }),
      h.events,
    ];
    expect(JSON.stringify(outputs)).not.toContain(SECRET);
    expect(await h.invoke('api:curl', { template: template(bearer), scope: scratch })).toEqual({
      ok: true,
      text: "curl 'https://api.example.com/items' -H 'Authorization: Bearer <secret:token>'",
    });
  });
});

describe('sending', () => {
  it('resolves environment variables and secret variables by vault name', async () => {
    const h = await Harness.create();
    h.folder = await tempDir();
    const collection = await h.invoke('api:collections:create', { name: 'Pets' });
    if (!collection) throw new Error('not created');
    await h.invoke('api:environments:save', {
      collectionId: collection.id,
      environments: {
        version: 1,
        environments: [
          {
            id: 'dev',
            name: 'Dev',
            variables: [{ name: 'base', value: 'https://dev.example.com' }],
            secrets: ['apiKey'],
          },
        ],
      },
    });
    h.vault.put(`api:${collection.id}:env:dev:apiKey`, SECRET, ['https://dev.example.com']);
    const scope: ApiScope = {
      kind: 'collection',
      collectionId: collection.id,
      environmentId: 'dev',
    };
    const result = await h.send(
      { url: '{{base}}/items', headers: [{ name: 'X-Key', value: '{{apiKey}}', enabled: true }] },
      scope,
    );
    expect(result).toMatchObject({ ok: true });
    expect(h.host.requests[0]!.request).toMatchObject({
      url: 'https://dev.example.com/items',
      headers: [{ name: 'X-Key', value: SECRET, secret: true }],
    });
    expect(h.eventsOn('api:history:changed')).toHaveLength(2);
    expect((await h.invoke('api:history:list', undefined))[0]).toMatchObject({
      collectionName: 'Pets',
      status: 200,
    });
  });

  it('keeps a spool file only for a binary body and releases it on tab close', async () => {
    const h = await Harness.create();
    const spoolDir = join(h.dataDir, 'spool');
    h.host.answer = async (_request, spool) => {
      await writeFile(spool.path, 'bytes', { mode: 0o600 });
      return {
        ok: true,
        response: response({ body: { kind: 'binary', bytes: 5, spoolId: spool.spoolId } }),
      };
    };
    const result = await h.send({});
    if (!result.ok || result.response.body.kind !== 'binary') throw new Error('expected binary');
    expect(await readdir(spoolDir)).toHaveLength(1);

    h.savePath = join(await tempDir(), 'out.bin');
    expect(await h.invoke('api:spool:saveAs', { spoolId: result.response.body.spoolId })).toEqual({
      path: h.savePath,
    });

    h.host.answer = async (_request, spool) => {
      await writeFile(spool.path, 'partial');
      return { ok: true, response: response() };
    };
    await h.send({}, scratch, 'r2');
    expect(await readdir(spoolDir)).toHaveLength(1);

    h.vault.put(scratchKey('a'), 'x');
    h.vault.put('api:scratch:tab-2:a', 'y');
    await h.invoke('api:tab:closed', { tabId: TAB });
    expect(await readdir(spoolDir)).toEqual([]);
    expect([...h.vault.values.keys()]).toEqual(['api:scratch:tab-2:a']);
  });

  it('cancels the tab requests on tab close', async () => {
    const h = await Harness.create();
    let finish: (outcome: RequestOutcome) => void = () => undefined;
    h.host.answer = () => new Promise((resolve) => (finish = resolve));
    const pending = h.send({});
    await settle();
    await h.invoke('api:tab:closed', { tabId: TAB });
    expect(h.host.cancelled).toEqual(['r1']);
    finish({ ok: false, error: { code: 'cancelled' } });
    expect(await pending).toEqual({ ok: false, error: { code: 'cancelled' } });
  });

  it('adds the failing certificate to cert-invalid and trusts it after the dialog', async () => {
    const h = await Harness.create();
    const request = {
      hostname: 'api.example.com',
      errorCode: -202,
      certificate: {
        fingerprint: 'sha256/abc',
        subjectName: 'CN=api.example.com',
        issuerName: 'CN=api.example.com',
        validStart: 1_700_000_000,
        validExpiry: 1_800_000_000,
      },
    };
    expect(h.main.verifyCertificate(request)).toBe(-3);
    h.host.answer = async () => ({
      ok: false,
      error: {
        code: 'cert-invalid',
        hostname: 'api.example.com',
        reason: 'self signed',
        certificate: null,
      },
    });
    expect(await h.send({})).toMatchObject({
      error: { certificate: { fingerprint256: 'sha256/abc', subject: 'CN=api.example.com' } },
    });

    h.confirmAnswer = false;
    expect(await h.invoke('api:cert:trust', { hostname: 'api.example.com' })).toEqual({
      trusted: false,
    });
    expect(h.main.verifyCertificate(request)).toBe(-3);

    h.confirmAnswer = true;
    expect(await h.invoke('api:cert:trust', { hostname: 'api.example.com' })).toEqual({
      trusted: true,
    });
    const detail = h.prompts.at(-1)!.detail;
    expect(detail).toContain('sha256/abc');
    expect(detail).toContain('Issuer: CN=api.example.com');
    expect(detail).toContain('every port');
    expect(h.sessionsRenewed).toBe(1);
    expect(h.main.verifyCertificate(request)).toBe(0);
    expect(await h.invoke('api:cert:trust', { hostname: 'never.test' })).toEqual({
      trusted: false,
    });

    await h.invoke('api:cert:untrust', { hostname: 'api.example.com' });
    expect(h.sessionsRenewed).toBe(2);
    expect(h.main.verifyCertificate(request)).toBe(-3);
  });

  it('refuses a request id that is already running and stops on quit', async () => {
    const h = await Harness.create();
    h.host.answer = () => new Promise(() => undefined);
    void h.send({});
    await settle();
    await expect(h.send({})).rejects.toThrow('already running');
    await h.main.shutdown();
    expect(h.host.cancelled).toEqual(['r1']);
    expect(h.host.stopped).toBe(true);
    expect(await h.invoke('api:history:list', undefined)).toEqual([]);
    await expect(h.send({}, scratch, 'r9')).rejects.toThrow('closing');
  });
});

describe('saving', () => {
  it('blocks a save with token-like literals unless allowed', async () => {
    const h = await Harness.create();
    h.folder = await tempDir();
    const collection = await h.invoke('api:collections:create', { name: 'Pets' });
    if (!collection) throw new Error('not created');
    const leaky = template({
      headers: [
        { name: 'Authorization', value: 'Bearer abcdEFGH1234ijklMNOP5678qrstUVWX', enabled: true },
      ],
    });
    const blocked = await h.invoke('api:requests:save', {
      collectionId: collection.id,
      slug: null,
      template: leaky,
    });
    expect(blocked.saved).toBe(false);
    expect(blocked.findings).toHaveLength(1);
    expect(await readdir(h.folder)).toEqual(['boafodesk-collection.json']);

    const saved = await h.invoke('api:requests:save', {
      collectionId: collection.id,
      slug: null,
      template: leaky,
      allowTokens: true,
    });
    expect(saved).toEqual({ saved: true, slug: 'request', findings: [] });
    expect(h.eventsOn('api:collections:changed').length).toBeGreaterThan(0);
  });

  it('deletes the secrets of a removed environment', async () => {
    const h = await Harness.create();
    h.folder = await tempDir();
    const collection = await h.invoke('api:collections:create', { name: 'Pets' });
    if (!collection) throw new Error('not created');
    const env = { id: 'dev', name: 'Dev', variables: [], secrets: ['k'] };
    await h.invoke('api:environments:save', {
      collectionId: collection.id,
      environments: { version: 1, environments: [env] },
    });
    await h.invoke('api:secret:set', {
      scope: { kind: 'collection', collectionId: collection.id, environmentId: 'dev' },
      name: 'k',
      value: SECRET,
    });
    h.vault.put(`api:${collection.id}:collection:k`, 'kept');
    await h.invoke('api:environments:save', {
      collectionId: collection.id,
      environments: { version: 1, environments: [] },
    });
    expect([...h.vault.values.keys()]).toEqual([`api:${collection.id}:collection:k`]);
  });
});

describe('specs', () => {
  it('opens a spec file from the dialog and by path only when main handed it out', async () => {
    const h = await Harness.create();
    const file = join(await tempDir(), 'pets.yaml');
    await writeFile(file, 'openapi: 3.0.0');
    await expect(h.invoke('api:spec:openFile', { path: file })).rejects.toThrow('file dialog');
    expect(h.specHosts).toHaveLength(0);

    h.specFile = file;
    expect(await h.invoke('api:spec:openFile', { path: null })).toMatchObject({
      path: file,
      result: { ok: true, spec: { title: 'Pets' } },
    });
    expect(h.specHosts[0]!.killed).toBe(true);
    expect(await h.invoke('api:spec:openFile', { path: file })).toMatchObject({
      result: { ok: true },
    });

    h.specFile = null;
    expect(await h.invoke('api:spec:openFile', { path: null })).toBeNull();
  });

  it('fetches a spec URL and its refs through api-host with its own origin allowed', async () => {
    const h = await Harness.create();
    expect(
      await h.invoke('api:spec:openUrl', {
        url: 'https://specs.example.com/pets.yaml',
        allowedOrigins: ['https://refs.example.com'],
      }),
    ).toMatchObject({ ok: true });
    expect(h.host.fetches[0]).toEqual({
      url: 'https://specs.example.com/pets.yaml',
      allowedOrigins: ['https://specs.example.com', 'https://refs.example.com'],
    });
    expect(h.specHosts[0]!.sent[0]).toMatchObject({
      type: 'parse',
      baseUrl: 'https://specs.example.com/pets.yaml',
      allowedOrigins: ['https://specs.example.com', 'https://refs.example.com'],
    });
    expect(await h.invoke('api:spec:openUrl', { url: 'file:///etc/hosts' })).toMatchObject({
      ok: false,
      error: { code: 'invalid-url' },
    });
  });
});
