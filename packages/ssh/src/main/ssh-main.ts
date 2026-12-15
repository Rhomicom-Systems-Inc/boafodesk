import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import {
  forwardSpecSchema,
  sshProfileSchema,
  sshPromptAnswerSchema,
  sshTargetSchema,
  UserFacingError,
  type MainMessagePort,
  type MainRegistry,
  type RemoteHostAccess,
  type SecretStore,
  type SshProfile,
  type SshProfileWriter,
} from '@boafodesk/contracts';
import type { ConfigContext } from '../config';
import type { HostEvent, HostRequest } from '../host/protocol';
import { ConnectionManager } from './connection-manager';
import { chooseAgent, localUser } from './environment';
import { forwardLink } from './forward-link';
import { KnownHostsStore } from './known-hosts';
import type { SshParser } from './parser';
import { PlanBuilder } from './plan';
import { ProfileStore } from './profile-store';

/** The remote-host process as main sees it. */
export interface RemoteHost {
  /** `ports` are Electron MessagePortMain objects for the extension the request names. */
  post(request: HostRequest, ports?: readonly MainMessagePort[]): void;
  stop(): Promise<void>;
}

/** Everything the SSH main module needs from Electron and the machine, injected so tests can run it. */
export interface SshMainDeps {
  readonly userData: string;
  readonly homedir: string;
  readonly parser: SshParser;
  readonly configContext: ConfigContext;
  /** known_hosts files read for every host, e.g. ~/.ssh/known_hosts and /etc/ssh/ssh_known_hosts. */
  readonly sharedKnownHosts: readonly string[];
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  startHost(onEvent: (event: HostEvent) => void, onCrash: () => void): RemoteHost;
  /** Sends ssh:profilesChanged to every window. */
  broadcastProfilesChanged(): void;
  /** Asks the user for a download folder, attached to the window. Null if cancelled. */
  pickFolder(windowId: number): Promise<string | null>;
  /** Asks the user for a private key file, attached to the window. Null if cancelled. */
  pickKeyFile(windowId: number): Promise<string | null>;
  /** Calls `listener` with the id of each window that closes. */
  onWindowClosed(listener: (windowId: number) => void): void;
  readonly detachGraceMs?: number;
  readonly exists?: (path: string) => boolean;
}

export const PROFILES_FILE = 'ssh-profiles.json';
export const KNOWN_HOSTS_FILE = 'known_hosts';

const secretKey = (profileId: string, kind: 'password' | 'passphrase'): string =>
  `ssh:${profileId}:${kind}`;

/** Registers every ssh:* and sftp:* handler. Returns the connection manager for tests. */
export function registerSshMain(registry: MainRegistry, deps: SshMainDeps): ConnectionManager {
  const exists = deps.exists ?? existsSync;
  const profiles = new ProfileStore(join(deps.userData, PROFILES_FILE));
  const knownHosts = new KnownHostsStore(
    join(deps.userData, KNOWN_HOSTS_FILE),
    deps.sharedKnownHosts,
    deps.parser,
  );
  const configPath = join(deps.homedir, '.ssh', 'config');

  /** The SecretStore, or null when no module provides one. */
  const secretStore = (): SecretStore | null => {
    try {
      return registry.service('secrets');
    } catch {
      // registry.service throws only when no module provides the service.
      return null;
    }
  };
  /** The SecretStore when it can be used now. */
  const usableSecrets = (): SecretStore | null => {
    const store = secretStore();
    return store && store.available() ? store : null;
  };

  const plans = new PlanBuilder({
    parser: deps.parser,
    configPath,
    context: deps.configContext,
    homedir: deps.homedir,
    defaultUser: localUser(),
    getProfile: (id) => profiles.get(id),
    secrets: usableSecrets,
    agentFor: (identityAgent) => chooseAgent(identityAgent, deps.platform, deps.env, exists),
    exists,
    newId: randomUUID,
  });

  const transferListeners = new Set<(event: unknown) => void>();
  const vncListeners = new Set<(event: unknown) => void>();
  const crashListeners = new Set<() => void>();
  const closedListeners = new Set<(connectionId: string) => void>();
  /** Calls every listener, so one that throws does not keep the others from running. */
  const notify = <A extends unknown[]>(
    listeners: Set<(...args: A) => void>,
    what: string,
    ...args: A
  ): void => {
    for (const listener of [...listeners]) {
      try {
        listener(...args);
      } catch (error) {
        console.error(
          `An ${what} listener failed:`,
          error instanceof Error ? error.message : error,
        );
      }
    }
  };

  let manager: ConnectionManager | null = null;
  const host = deps.startHost(
    (event) => {
      if (event.type === 'transfer') notify(transferListeners, 'onTransferEvent', event.event);
      else if (event.type === 'vnc') notify(vncListeners, 'onVncEvent', event.event);
      else manager?.onHostEvent(event);
    },
    () => {
      manager?.onHostCrash();
      notify(crashListeners, 'onCrash');
    },
  );
  manager = new ConnectionManager({
    post: (request) => host.post(request),
    send: (windowId, channel, payload) => registry.send(windowId, channel, payload),
    knownHosts,
    secrets: usableSecrets,
    onSecretSaved: async (profileId, kind) => {
      const flag = kind === 'password' ? { hasPassword: true } : { hasPassphrase: true };
      if (await profiles.setFlags(profileId, flag)) deps.broadcastProfilesChanged();
    },
    newId: randomUUID,
    onClosed: (id) => notify(closedListeners, 'onSshConnectionClosed', id),
    ...(deps.detachGraceMs !== undefined ? { detachGraceMs: deps.detachGraceMs } : {}),
  });
  const connections = manager;

  const subscribe = <L>(listeners: Set<L>, listener: L): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const remoteHost: RemoteHostAccess = {
    postTransfer: (message) => host.post({ type: 'transfer', message }),
    onTransferEvent: (listener) => subscribe(transferListeners, listener),
    onCrash: (listener) => subscribe(crashListeners, listener),
    sshConnectionLabel: (connectionId) => connections.label(connectionId),
    onSshConnectionClosed: (listener) => subscribe(closedListeners, listener),
    sameSshTarget: (closedId, liveId, windowId) =>
      connections.sameTarget(closedId, liveId, windowId),
    postVnc: (message, ports) => host.post({ type: 'vnc', message }, ports),
    onVncEvent: (listener) => subscribe(vncListeners, listener),
    sshConnectionReady: (connectionId, windowId) => connections.readyFor(connectionId, windowId),
    adoptSshConnection: (connectionId, windowId) => connections.adopt(connectionId, windowId),
    closeSshConnection: (connectionId) => connections.close(connectionId),
  };
  registry.provide('remoteHost', remoteHost);

  const sshProfiles: SshProfileWriter = {
    list: () => profiles.list(),
    async add(candidate, secrets) {
      const profile = sshProfileSchema.parse(candidate);
      if (await profiles.get(profile.id)) throw new Error('A profile with this id already exists');
      const store = usableSecrets();
      const saved: ('password' | 'passphrase')[] = [];
      if (store) {
        for (const kind of ['password', 'passphrase'] as const) {
          const value = secrets[kind];
          if (value === undefined || value === '') continue;
          await store.set(secretKey(profile.id, kind), value);
          saved.push(kind);
        }
      }
      try {
        await profiles.save(profile, {
          hasPassword: saved.includes('password'),
          hasPassphrase: saved.includes('passphrase'),
        });
      } catch (error) {
        // Do not leave secrets behind for a profile that was never saved.
        if (store && saved.length > 0) await store.deletePrefix(`ssh:${profile.id}:`);
        throw error;
      }
      deps.broadcastProfilesChanged();
      return { secretsSaved: saved.length };
    },
  };
  registry.provide('sshProfiles', sshProfiles);

  registry.handle('ssh:profiles:list', () => profiles.list());

  registry.handle('ssh:profiles:save', async (request) => {
    const profile: SshProfile = sshProfileSchema.parse(request.profile);
    const existing = await profiles.get(profile.id);
    let hasPassword = existing?.hasPassword ?? false;
    let hasPassphrase = existing?.hasPassphrase ?? false;
    const changes: [kind: 'password' | 'passphrase', value: string | null][] = [];
    if (request.password !== undefined) changes.push(['password', request.password]);
    if (request.passphrase !== undefined) changes.push(['passphrase', request.passphrase]);
    if (changes.length > 0) {
      const secrets = usableSecrets();
      if (!secrets)
        throw new UserFacingError('Passwords cannot be saved now: the vault is locked or missing');
      for (const [kind, value] of changes) {
        if (value === null) await secrets.delete(secretKey(profile.id, kind));
        else await secrets.set(secretKey(profile.id, kind), value);
        if (kind === 'password') hasPassword = value !== null;
        else hasPassphrase = value !== null;
      }
    }
    const saved = await profiles.save(profile, { hasPassword, hasPassphrase });
    deps.broadcastProfilesChanged();
    return saved;
  });

  registry.handle('ssh:profiles:delete', async (request) => {
    const existing = await profiles.get(request.id);
    if (!existing) return;
    const store = secretStore();
    if (store) {
      if (!store.available() && (existing.hasPassword || existing.hasPassphrase)) {
        throw new UserFacingError(
          'Unlock the vault first, so the saved password can be deleted too',
        );
      }
      if (store.available()) await store.deletePrefix(`ssh:${request.id}:`);
    }
    await profiles.delete(request.id);
    deps.broadcastProfilesChanged();
  });

  registry.handle('ssh:config:import', async () => {
    const result = deps.parser.importProfiles(configPath, deps.configContext, randomUUID);
    const { added, taken } = await profiles.addNew(result.profiles);
    if (added > 0) deps.broadcastProfilesChanged();
    return {
      imported: added,
      skipped: [
        ...result.skipped,
        ...taken.map((name) => ({ host: name, reason: 'A profile with this name already exists' })),
      ],
    };
  });

  registry.handle('ssh:connect', async (request, sender) => {
    const target = sshTargetSchema.parse(request.target);
    const built = await plans.build(
      target,
      request.cols,
      request.rows,
      request.shell !== false,
      request.forwards !== false,
    );
    const connectionId = connections.open(built.plan, built.hops, sender.windowId);
    return { connectionId, title: built.title };
  });

  registry.handle('ssh:answer', (request, sender) =>
    connections.answer(
      request.connectionId,
      request.promptId,
      sshPromptAnswerSchema.parse(request.answer),
      sender.windowId,
    ),
  );

  registry.handle('ssh:attach', (request, sender) =>
    connections.attach(request.connectionId, sender.windowId),
  );

  registry.handle('ssh:write', (request, sender) => {
    connections.write(request.connectionId, request.data, sender.windowId);
  });

  registry.handle('ssh:resize', (request, sender) => {
    connections.resize(request.connectionId, request.cols, request.rows, sender.windowId);
  });

  registry.handle('ssh:disconnect', (request, sender) => {
    connections.disconnect(request.connectionId, sender.windowId);
  });

  registry.handle('ssh:forward:start', (request) =>
    connections.startForward(request.connectionId, forwardSpecSchema.parse(request.spec)),
  );

  registry.handle('ssh:forward:stop', (request) =>
    connections.stopForward(request.connectionId, request.forwardId),
  );

  registry.handle('ssh:forward:list', (request) => connections.listForwards(request.connectionId));

  registry.handle('ssh:forward:link', (request, sender) => {
    if (!connections.readyFor(request.connectionId, sender.windowId)) {
      throw new UserFacingError('This SSH connection is not open in this window.');
    }
    const forward = connections
      .listForwards(request.connectionId)
      .find((item) => item.forwardId === request.forwardId);
    const link = forward ? forwardLink(forward) : null;
    if (!link) throw new UserFacingError('This forward has no address to open.');
    return link;
  });

  registry.handle('ssh:knownHosts:forget', async (request) => ({
    removed: await knownHosts.forget(request.host, request.port),
  }));

  registry.handle('sftp:realpath', (request) =>
    connections.realpath(request.connectionId, request.path),
  );

  registry.handle('sftp:list', (request) => connections.list(request.connectionId, request.path));

  registry.handle('sftp:mkdir', async (request) => {
    await connections.call(request.connectionId, { op: 'mkdir', path: request.path });
  });

  registry.handle('sftp:rename', async (request) => {
    await connections.call(request.connectionId, {
      op: 'rename',
      from: request.from,
      to: request.to,
    });
  });

  registry.handle('sftp:delete', async (request) => {
    await connections.call(request.connectionId, { op: 'delete', path: request.path });
  });

  registry.handle('sftp:upload', async (request, sender) => {
    const paths = registry.service('paths');
    for (const localPath of request.localPaths) {
      if (!paths.isAllowed(localPath)) {
        throw new Error(`Access to ${localPath} was not granted`);
      }
    }
    const transferId = await connections.startTransfer(request.connectionId, sender.windowId, {
      op: 'upload',
      localPaths: request.localPaths,
      remoteDir: request.remoteDir,
    });
    return { transferId };
  });

  registry.handle('sftp:download', async (request, sender) => {
    if (!connections.has(request.connectionId)) throw new Error('Unknown SSH connection');
    const localDir = await deps.pickFolder(sender.windowId);
    if (localDir === null) return { transferId: null };
    const transferId = await connections.startTransfer(request.connectionId, sender.windowId, {
      op: 'download',
      remotePaths: request.remotePaths,
      localDir,
    });
    return { transferId };
  });

  // The path only goes into a connect target. Main reads the file when it
  // connects, so the page gets no access to it.
  registry.handle('ssh:pickKeyFile', async (_request, sender) => ({
    path: await deps.pickKeyFile(sender.windowId),
  }));

  registry.handle('sftp:cancel', (request, sender) => {
    connections.cancelTransfer(request.transferId, sender.windowId);
  });

  deps.onWindowClosed((windowId) => connections.detachWindow(windowId));
  registry.onShutdown(() => host.stop());
  return connections;
}
