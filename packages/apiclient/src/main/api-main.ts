import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import {
  API_SPEC_REF_DOCS_MAX,
  API_SPEC_TEXT_MAX_BYTES,
  apiSendResultSchema,
  invokeChannels,
  UserFacingError,
  type ApiHistoryEntry,
  type ApiRequestTemplate,
  type ApiScope,
  type ApiSendResult,
  type ApiSpecResult,
  type EventChannel,
  type EventPayload,
  type InvokeChannel,
  type MainRegistry,
} from '@boafodesk/contracts';
import type { z } from 'zod';
import type { SpecHostRequest } from '../shared/spec-host-protocol';
import { scanEnvironments, scanTemplate } from '../shared/token-scan';
import type { ApiHostLink, ClientTimers, HostProcess } from './api-host-client';
import { CertTrust, type VerifyRequest } from './certs';
import { Collections } from './collections';
import { buildCurl } from './curl';
import { messageOf } from './files';
import { History } from './history';
import { Redactor } from './redact';
import { resolveTemplate, templateReferences, type Lookup, type ResolveValues } from './resolve';
import { ApiSecrets, environmentPrefix, lookupPrefixes, scratchPrefix } from './secrets';
import { readSpecFile } from './spec-file';
import { createRefFetcher, runSpecJob, type SpecJob } from './spec-job';
import { Spool } from './spool';

/** What a confirmation dialog says. English: main has no translations. */
export interface ConfirmPrompt {
  readonly message: string;
  readonly detail: string;
  readonly confirmLabel: string;
}

export interface ApiClientMainDeps {
  /** Creates the link to api-host. Called once, on the first request or fetch. */
  readonly createApiHost: () => ApiHostLink;
  /** Forks one api-spec-host process for a parse job. */
  readonly forkSpecHost: () => HostProcess<SpecHostRequest>;
  /** Ids of every open window, for events sent to all of them. */
  windowIds(): readonly number[];
  /** Asks the user in a native dialog on the window. True when they agreed. */
  confirm(windowId: number, prompt: ConfirmPrompt): Promise<boolean>;
  /** Asks for a folder. Null if cancelled. */
  pickFolder(windowId: number, purpose: 'create' | 'open'): Promise<string | null>;
  /** Asks for a spec file. Null if cancelled. */
  pickSpecFile(windowId: number): Promise<string | null>;
  /** Asks where to save a response body. Null if cancelled. */
  saveAsPath(windowId: number, defaultName: string): Promise<string | null>;
  /**
   * Moves api-host to a fresh session. The network service caches each
   * certificate check per session, so this makes a trust change apply to the
   * next request.
   */
  renewSession(): void;
  /** Folder for the package's files under user data. */
  readonly dataDir: string;
  readonly timers?: ClientTimers;
  readonly now?: () => number;
  readonly newId?: () => string;
}

export interface ApiClientMain {
  /** The answer for the api-client session's certificate verify proc. */
  verifyCertificate(request: VerifyRequest): number;
  /** Creates the spool folder and deletes what an earlier run left in it. */
  startup(): Promise<void>;
  shutdown(): Promise<void>;
}

const realTimers: ClientTimers = {
  set: (callback, ms) => setTimeout(callback, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** Recently opened spec files main may open again by path in this run. */
const SPEC_PATHS_MAX = 100;

/**
 * The request with the contract's defaults filled in. The IPC router has
 * validated it already; handler types show the schema's input, so parse again.
 */
function input<C extends InvokeChannel>(
  channel: C,
  request: unknown,
): z.output<(typeof invokeChannels)[C]['request']> {
  return invokeChannels[channel].request.parse(request) as z.output<
    (typeof invokeChannels)[C]['request']
  >;
}

const miss = (secret: boolean, vaultLocked: boolean): Lookup => ({
  ok: false,
  secret,
  vaultLocked,
});

interface Flight {
  readonly tabId: string;
  cancelled: boolean;
  sent: boolean;
}

/** Registers the api:* handlers. */
export function registerApiClientMain(
  registry: MainRegistry,
  deps: ApiClientMainDeps,
): ApiClientMain {
  const timers = deps.timers ?? realTimers;
  const now = deps.now ?? Date.now;
  const newId = deps.newId ?? randomUUID;

  const certs = new CertTrust(join(deps.dataDir, 'trusted-certificates.json'));
  const secrets = new ApiSecrets(
    () => registry.service('secrets'),
    join(deps.dataDir, 'secret-names.json'),
  );
  const collections = new Collections(join(deps.dataDir, 'collections.json'), newId);
  const spool = new Spool(join(deps.dataDir, 'spool'));
  const history = new History();
  const flights = new Map<string, Flight>();
  const specJobs = new Set<SpecJob>();
  const specPaths: string[] = [];
  let host: ApiHostLink | null = null;
  let stopped = false;

  const apiHost = (): ApiHostLink => {
    host ??= deps.createApiHost();
    return host;
  };

  const broadcast = <C extends EventChannel>(channel: C, payload: EventPayload<C>): void => {
    for (const windowId of deps.windowIds()) registry.send(windowId, channel, payload);
  };

  const ensureRunning = (): void => {
    if (stopped) throw new UserFacingError('The app is closing');
  };

  // ---- variables and secrets ----

  /** Loads every value the template names, so resolving is a pure step. */
  const loadValues = async (
    template: ApiRequestTemplate,
    scope: ApiScope,
  ): Promise<{ values: ResolveValues; origins: Map<string, readonly string[]> }> => {
    const refs = templateReferences(template);
    const plain = new Map<string, string>();
    let secretVariables = new Set<string>();
    if (scope.kind === 'collection' && scope.environmentId !== null) {
      const file = await collections.getEnvironments(scope.collectionId);
      const environment = file.environments.find((entry) => entry.id === scope.environmentId);
      if (!environment) throw new UserFacingError('The environment no longer exists');
      for (const variable of environment.variables) plain.set(variable.name, variable.value);
      secretVariables = new Set(environment.secrets);
    }
    const origins = new Map<string, readonly string[]>();
    const readKey = async (key: string, name: string): Promise<Lookup> => {
      const read = await secrets.read(key);
      if (!read.ok) return miss(true, read.vaultLocked);
      origins.set(key, read.secret.origins);
      return {
        ok: true,
        value: read.secret.value,
        secret: { name, key, value: read.secret.value },
      };
    };

    const variables = new Map<string, Lookup>();
    for (const name of refs.variables) {
      const value = plain.get(name);
      if (value !== undefined) variables.set(name, { ok: true, value, secret: null });
      else if (secretVariables.has(name) && scope.kind === 'collection' && scope.environmentId) {
        variables.set(
          name,
          await readKey(environmentPrefix(scope.collectionId, scope.environmentId) + name, name),
        );
      } else variables.set(name, miss(false, false));
    }
    const secretValues = new Map<string, Lookup>();
    for (const name of refs.secrets) {
      let found: Lookup = miss(true, false);
      for (const prefix of lookupPrefixes(scope)) {
        const lookup = await readKey(prefix + name, name);
        if (lookup.ok) {
          found = lookup;
          break;
        }
        if (lookup.vaultLocked) found = lookup;
      }
      secretValues.set(name, found);
    }
    return {
      values: {
        variable: (name) => variables.get(name) ?? miss(false, false),
        secret: (name) => secretValues.get(name) ?? miss(true, false),
      },
      origins,
    };
  };

  // ---- sending ----

  const finishResult = (result: ApiSendResult, redactor: Redactor | null): ApiSendResult => {
    if (!redactor) return result;
    const redacted: ApiSendResult = result.ok
      ? {
          ok: true,
          response: {
            ...result.response,
            finalUrl: redactor.text(result.response.finalUrl),
            redirects: result.response.redirects.map((hop) => ({
              ...hop,
              url: redactor.text(hop.url),
            })),
          },
        }
      : { ok: false, error: redactor.deep(result.error) };
    const checked = apiSendResultSchema.safeParse(redacted);
    if (checked.success) return checked.data;
    // Redaction made a field too long or no longer an origin: say less instead.
    return { ok: false, error: { code: 'network', message: 'The request failed.' } };
  };

  const send = async (
    request: {
      requestId: string;
      tabId: string;
      template: ApiRequestTemplate;
      scope: ApiScope;
      allowRedirectTo: string[];
    },
    flight: Flight,
    windowId: number,
  ): Promise<ApiSendResult> => {
    const { values, origins } = await loadValues(request.template, request.scope);
    const resolved = resolveTemplate(request.template, values);
    if (!resolved.ok) return { ok: false, error: resolved.error };
    const redactor = new Redactor(resolved.resolved);
    const origin = new URL(resolved.resolved.request.url).origin;
    const host = new URL(origin).host;

    for (const secret of resolved.resolved.secrets) {
      if (origins.get(secret.key)?.includes(origin)) continue;
      if (flight.cancelled) return { ok: false, error: { code: 'cancelled' } };
      const allowed = await deps.confirm(windowId, {
        message: `Send the secret "${secret.name}" to ${host}?`,
        detail:
          `This request sends the secret "${secret.name}" to ${origin}, where it has not gone before. ` +
          'A collection from someone else can point a request at any server. ' +
          `Allow it only if ${host} should get this secret. Your answer is kept for this secret and origin.`,
        confirmLabel: 'Allow',
      });
      if (!allowed) {
        return {
          ok: false,
          error: { code: 'secret-origin-denied', secretName: secret.name, origin },
        };
      }
      await secrets.addOrigin(secret.key, origin);
    }
    if (flight.cancelled) return { ok: false, error: { code: 'cancelled' } };
    ensureRunning();

    const target = spool.allocate(request.tabId);
    const sentAt = now();
    flight.sent = true;
    const outcome = await apiHost().request(
      request.requestId,
      { ...resolved.resolved.request, allowRedirectTo: request.allowRedirectTo },
      target,
      (receivedBytes, contentLength) =>
        registry.send(windowId, 'api:request:progress', {
          requestId: request.requestId,
          receivedBytes,
          contentLength,
        }),
    );
    const body = outcome.ok ? outcome.response.body : null;
    const kept =
      body !== null &&
      (body.kind === 'binary' || body.kind === 'spooled') &&
      body.spoolId === target.spoolId;
    // Also when the tab closed or the app began to quit while the body arrived.
    if (!kept || stopped || spool.path(target.spoolId) === null) {
      await spool.discard(target);
    }

    let result: ApiSendResult = outcome;
    if (!outcome.ok && outcome.error.code === 'cert-invalid') {
      result = {
        ok: false,
        error: { ...outcome.error, certificate: certs.failure(outcome.error.hostname) },
      };
    }
    result = finishResult(result, redactor);

    history.add({
      id: newId(),
      sentAt,
      template: request.template,
      collectionName:
        request.scope.kind === 'collection' ? collections.nameOf(request.scope.collectionId) : null,
      status: result.ok ? result.response.status : null,
      errorCode: result.ok ? null : result.error.code,
      timeMs: result.ok ? result.response.timeMs : null,
    } satisfies Omit<ApiHistoryEntry, 'template'> & { template: ApiRequestTemplate });
    broadcast('api:history:changed', {});
    return result;
  };

  registry.handle('api:request:send', async (raw, sender) => {
    const request = input('api:request:send', raw);
    ensureRunning();
    if (flights.has(request.requestId)) {
      throw new UserFacingError('A request with this id is already running');
    }
    const flight: Flight = { tabId: request.tabId, cancelled: false, sent: false };
    flights.set(request.requestId, flight);
    try {
      return await send(request, flight, sender.windowId);
    } finally {
      flights.delete(request.requestId);
    }
  });

  const cancel = (requestId: string): void => {
    const flight = flights.get(requestId);
    if (!flight) return;
    flight.cancelled = true;
    if (flight.sent) host?.cancelRequest(requestId);
  };

  registry.handle('api:request:cancel', ({ requestId }) => cancel(requestId));

  registry.handle('api:curl', async (raw) => {
    const { template, scope } = input('api:curl', raw);
    const { values } = await loadValues(template, scope);
    const result = buildCurl(template, values);
    return result.ok ? { ok: true, text: result.text } : { ok: false, error: result.error };
  });

  // ---- secrets ----

  registry.handle('api:secret:set', ({ scope, name, value }) => secrets.set(scope, name, value));
  registry.handle('api:secret:delete', ({ scope, name }) => secrets.delete(scope, name));
  registry.handle('api:secret:list', async ({ scope }) => ({ secrets: await secrets.list(scope) }));

  // ---- collections ----

  const changed = (collectionId: string | null): void =>
    broadcast('api:collections:changed', { collectionId });

  registry.handle('api:collections:list', () => collections.list());

  registry.handle('api:collections:create', async ({ name }, sender) => {
    const folder = await deps.pickFolder(sender.windowId, 'create');
    if (folder === null) return null;
    const collection = await collections.create(folder, name);
    changed(collection.id);
    return collection;
  });

  registry.handle('api:collections:open', async (_request, sender) => {
    const folder = await deps.pickFolder(sender.windowId, 'open');
    if (folder === null) return null;
    const collection = await collections.open(folder);
    changed(collection.id);
    return collection;
  });

  registry.handle('api:collections:get', ({ collectionId }) => collections.read(collectionId));

  registry.handle('api:collections:rename', async ({ collectionId, name }) => {
    const summary = await collections.rename(collectionId, name);
    changed(collectionId);
    return summary;
  });

  registry.handle('api:collections:forget', async ({ collectionId }) => {
    await collections.forget(collectionId);
    changed(null);
  });

  registry.handle('api:requests:get', ({ collectionId, slug }) =>
    collections.getRequest(collectionId, slug),
  );

  registry.handle('api:requests:save', async (raw) => {
    const { collectionId, slug, template, allowTokens } = input('api:requests:save', raw);
    if (!allowTokens) {
      const findings = scanTemplate(template).slice(0, 1000);
      if (findings.length > 0) return { saved: false, slug, findings };
    }
    const saved = await collections.saveRequest(collectionId, slug, template);
    changed(collectionId);
    return { saved: true, slug: saved, findings: [] };
  });

  registry.handle('api:requests:rename', async ({ collectionId, slug, name }) => {
    const next = await collections.renameRequest(collectionId, slug, name);
    changed(collectionId);
    return { slug: next };
  });

  registry.handle('api:requests:delete', async ({ collectionId, slug }) => {
    await collections.deleteRequest(collectionId, slug);
    changed(collectionId);
  });

  registry.handle('api:environments:get', ({ collectionId }) =>
    collections.getEnvironments(collectionId),
  );

  registry.handle('api:environments:save', async (raw) => {
    const { collectionId, environments, allowTokens } = input('api:environments:save', raw);
    if (!allowTokens) {
      const findings = scanEnvironments(environments).slice(0, 1000);
      if (findings.length > 0) return { saved: false, findings };
    }
    const removed = await collections.saveEnvironments(collectionId, environments);
    for (const environmentId of removed) {
      try {
        await secrets.deletePrefix(environmentPrefix(collectionId, environmentId));
      } catch (error) {
        console.error(
          `apiclient: could not delete a removed environment's secrets: ${messageOf(error)}`,
        );
      }
    }
    changed(collectionId);
    return { saved: true, findings: [] };
  });

  // ---- specs ----

  const parseSpec = async (
    text: string,
    baseUrl: string | null,
    allowedOrigins: readonly string[],
  ): Promise<ApiSpecResult> => {
    ensureRunning();
    const job = runSpecJob(
      { fork: deps.forkSpecHost, timers, refs: createRefFetcher(apiHost, allowedOrigins, newId) },
      newId(),
      text,
      baseUrl,
      allowedOrigins,
    );
    specJobs.add(job);
    try {
      return await job.result;
    } finally {
      specJobs.delete(job);
    }
  };

  const rememberSpecPath = (path: string): void => {
    const at = specPaths.indexOf(path);
    if (at !== -1) specPaths.splice(at, 1);
    specPaths.push(path);
    if (specPaths.length > SPEC_PATHS_MAX) specPaths.shift();
  };

  registry.handle('api:spec:openFile', async (raw, sender) => {
    const { path, allowedOrigins } = input('api:spec:openFile', raw);
    let chosen = path;
    if (chosen === null) {
      chosen = await deps.pickSpecFile(sender.windowId);
      if (chosen === null) return null;
    } else if (!specPaths.includes(chosen)) {
      throw new UserFacingError('Open the spec file from the file dialog.');
    }
    rememberSpecPath(chosen);
    const read = await readSpecFile(chosen, API_SPEC_TEXT_MAX_BYTES);
    if (!read.ok) return { path: chosen, result: { ok: false, error: read.error } };
    return { path: chosen, result: await parseSpec(read.text, null, allowedOrigins) };
  });

  registry.handle('api:spec:openUrl', async (raw) => {
    const { url, allowedOrigins } = input('api:spec:openUrl', raw);
    ensureRunning();
    let origin: string;
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('scheme');
      origin = parsed.origin;
    } catch {
      return { ok: false, error: { code: 'invalid-url', message: 'Enter an http or https URL.' } };
    }
    // The user typed the URL, which is consent for its origin, for the spec
    // and for its $ref documents. The parse job takes at most
    // API_SPEC_REF_DOCS_MAX origins, so the spec's own origin goes first.
    const origins = [...new Set([origin, ...allowedOrigins])].slice(0, API_SPEC_REF_DOCS_MAX);
    const fetched = await apiHost().fetch(newId(), url, origins, API_SPEC_TEXT_MAX_BYTES);
    if (!fetched.ok) return { ok: false, error: fetched.error };
    return parseSpec(fetched.text, fetched.finalUrl, origins);
  });

  // ---- certificates ----

  registry.handle('api:cert:trust', async ({ hostname }, sender) => {
    const failure = certs.failure(hostname);
    if (!failure) return { trusted: false };
    const day = (seconds: number): string => new Date(seconds * 1000).toISOString().slice(0, 10);
    const agreed = await deps.confirm(sender.windowId, {
      message: `Trust this certificate for ${hostname}?`,
      detail:
        `Subject: ${failure.subject}\nIssuer: ${failure.issuer}\nFingerprint: ${failure.fingerprint256}\n` +
        `Valid from ${day(failure.validStart)} to ${day(failure.validExpiry)}\n\n` +
        'This certificate did not pass the check. Trusting it lets the API client connect to ' +
        `${hostname} on every port while the server shows this exact certificate. ` +
        'Trust it only if you know why it fails, for example a self-signed certificate on your own server.',
      confirmLabel: 'Trust',
    });
    if (!agreed) return { trusted: false };
    if (!(await certs.trust(hostname))) return { trusted: false };
    deps.renewSession();
    return { trusted: true };
  });

  registry.handle('api:cert:trusted', () => certs.list());

  registry.handle('api:cert:untrust', async ({ hostname }) => {
    await certs.untrust(hostname);
    deps.renewSession();
  });

  // ---- spool, history and tabs ----

  registry.handle('api:spool:saveAs', async ({ spoolId }, sender) => {
    if (spool.path(spoolId) === null) throw new UserFacingError('The response is no longer kept.');
    const destination = await deps.saveAsPath(sender.windowId, 'response');
    if (destination === null) return { path: null };
    try {
      await spool.saveAs(spoolId, destination);
    } catch (error) {
      throw new UserFacingError(`Cannot save the response: ${messageOf(error)}`);
    }
    return { path: destination };
  });

  registry.handle('api:spool:release', ({ spoolId }) => spool.release(spoolId));

  registry.handle('api:history:list', () => history.list());

  registry.handle('api:tab:closed', async ({ tabId }) => {
    for (const [requestId, flight] of flights) if (flight.tabId === tabId) cancel(requestId);
    await spool.releaseTab(tabId);
    try {
      await secrets.deletePrefix(scratchPrefix(tabId));
    } catch (error) {
      console.error(`apiclient: could not delete a closed tab's secrets: ${messageOf(error)}`);
    }
  });

  const shutdown = async (): Promise<void> => {
    if (stopped) return;
    stopped = true;
    for (const requestId of flights.keys()) cancel(requestId);
    for (const job of specJobs) job.kill();
    if (host) await host.stop();
    await spool.releaseAll();
    history.clear();
  };
  registry.onShutdown(shutdown);

  return {
    verifyCertificate: (request) => certs.verify(request),
    startup: () => spool.sweep(),
    shutdown,
  };
}
