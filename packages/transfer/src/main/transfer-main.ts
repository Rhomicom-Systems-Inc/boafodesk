import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import {
  ftpPromptAnswerSchema,
  ftpTargetSchema,
  transferSiteSchema,
  UserFacingError,
  type EventChannel,
  type EventPayload,
  type MainRegistry,
  type SecretStore,
  type TransferSite,
  type TransferSiteWriter,
} from '@boafodesk/contracts';
import { listValueSchema } from '../engine/protocol';
import { maxConnectionsSetting, retriesSetting, transferSettings } from '../settings';
import { CertificateStore, serverKey } from './certificates';
import { asFileError } from './file-errors';
import { EngineLink, type EngineLimits } from './engine-link';
import { FtpConnections, sitePasswordKey } from './ftp-connections';
import { listLocalFolder } from './local';
import { QueueMirror, type QueueChange } from './queue-mirror';
import { RemoteEdits, watchFolder, type WatchFolder } from './remote-edit';
import { SiteStore } from './site-store';

export const SITES_FILE = 'transfer-sites.json';
export const CERTIFICATES_FILE = 'ftp-certificates.json';
export const EDIT_FOLDER = 'remote-edit';

/** Everything the transfer main module needs from Electron, injected so tests can run it. */
export interface TransferMainDeps {
  readonly userData: string;
  /** Ids of every open window, for events sent to all of them. */
  windowIds(): readonly number[];
  /** Asks the user for a folder, attached to the window. Null if cancelled. */
  pickFolder(windowId: number, defaultPath?: string): Promise<string | null>;
  /** Calls `listener` with the id of each window that closes. */
  onWindowClosed(listener: (windowId: number) => void): void;
  readonly platform?: NodeJS.Platform;
  readonly watch?: WatchFolder;
  readonly newId?: () => string;
  readonly detachGraceMs?: number;
  readonly callTimeoutMs?: number;
  readonly editTimeoutMs?: number;
  readonly editDebounceMs?: number;
  /** Clock for the startup sweep of old remote-edit folders. */
  readonly now?: () => number;
}

export interface TransferMain {
  readonly ftp: FtpConnections;
  readonly edits: RemoteEdits;
  readonly queue: QueueMirror;
  /** Resolves once the startup sweep of the remote-edit folder finished. */
  readonly swept: Promise<void>;
}

const realpathValue = z.union([z.string(), z.object({ path: z.string() })]);

const settingValue = (registry: MainRegistry, key: string, fallback: number): number => {
  const value = registry.service('settings').get<unknown>(key);
  return typeof value === 'number' ? value : fallback;
};

/** Registers every transfer:* and ftp:* handler and the transferSites service. */
export function registerTransferMain(registry: MainRegistry, deps: TransferMainDeps): TransferMain {
  for (const setting of transferSettings) registry.registerSetting(setting);
  const newId = deps.newId ?? randomUUID;
  const sites = new SiteStore(join(deps.userData, SITES_FILE));
  const certificates = new CertificateStore(join(deps.userData, CERTIFICATES_FILE));
  const queue = new QueueMirror();

  const broadcast = <C extends EventChannel>(channel: C, payload: EventPayload<C>): void => {
    for (const windowId of deps.windowIds()) registry.send(windowId, channel, payload);
  };
  const relayQueue = (change: QueueChange): void => {
    if (change.jobs.length > 0 || change.removed.length > 0) broadcast('transfer:queue', change);
  };

  /** The SecretStore, or null when no module provides one. */
  const secretStore = (): SecretStore | null => {
    try {
      return registry.service('secrets');
    } catch {
      // registry.service throws only when no module provides the service.
      return null;
    }
  };
  const usableSecrets = (): SecretStore | null => {
    const store = secretStore();
    return store && store.available() ? store : null;
  };

  const limits = (): EngineLimits => ({
    maxConnectionsPerServer: settingValue(
      registry,
      maxConnectionsSetting.key,
      maxConnectionsSetting.defaultValue,
    ),
    retries: settingValue(registry, retriesSetting.key, retriesSetting.defaultValue),
  });

  let ftp: FtpConnections | null = null;
  let edits: RemoteEdits | null = null;
  const closeEdits = (connectionId: string): void => {
    edits?.connectionClosed(connectionId).catch((error: unknown) => {
      console.error('Could not remove the remote-edit copies of a closed connection:', error);
    });
  };

  const link = new EngineLink(
    {
      remoteHost: () => registry.service('remoteHost'),
      limits,
      onLimitsChange(listener) {
        const settings = registry.service('settings');
        for (const setting of transferSettings) settings.onChange(setting.key, listener);
      },
      newId,
      ...(deps.callTimeoutMs !== undefined ? { callTimeoutMs: deps.callTimeoutMs } : {}),
    },
    {
      notice(event) {
        if (event.type === 'queue') relayQueue(queue.apply(event));
        else ftp?.notice(event);
      },
      crashed() {
        ftp?.crashed();
        relayQueue(queue.crashed('The transfer process stopped unexpectedly'));
        edits?.closeAll().catch((error: unknown) => {
          console.error('Could not remove the remote-edit copies after a crash:', error);
        });
      },
      sshClosed: closeEdits,
    },
  );

  const broadcastSitesChanged = (): void => broadcast('transfer:sitesChanged', {});

  ftp = new FtpConnections({
    post: (request) => link.post(request),
    certificateReply: (requestId, accept) =>
      link.post({ type: 'certificateReply', requestId, accept }),
    send: (windowId, channel, payload) => registry.send(windowId, channel, payload),
    getSite: (id) => sites.get(id),
    certificates,
    secrets: usableSecrets,
    async passwordSaved(siteId) {
      if (await sites.setHasPassword(siteId, true)) broadcastSitesChanged();
    },
    maxConnections: () => limits().maxConnectionsPerServer,
    closed: closeEdits,
    newId,
    ...(deps.detachGraceMs !== undefined ? { detachGraceMs: deps.detachGraceMs } : {}),
  });
  const connections = ftp;

  edits = new RemoteEdits({
    root: join(deps.userData, EDIT_FOLDER),
    platform: deps.platform ?? process.platform,
    call: (connectionId, call, timeoutMs) => link.call(connectionId, call, timeoutMs),
    grant: (path) => registry.service('paths').grant(path),
    status: (windowId, payload) => registry.send(windowId, 'transfer:edit:status', payload),
    newId,
    watch: deps.watch ?? watchFolder,
    ...(deps.editDebounceMs !== undefined ? { debounceMs: deps.editDebounceMs } : {}),
    ...(deps.editTimeoutMs !== undefined ? { timeoutMs: deps.editTimeoutMs } : {}),
  });
  const remoteEdits = edits;

  /** Throws unless the id names one of our FTP connections or a live SSH connection. */
  const requireConnection = (connectionId: string): void => {
    if (connections.has(connectionId)) return;
    if (link.sshLabel(connectionId) !== null) return;
    throw new Error('Unknown connection');
  };

  const requireAllowed = (path: string): void => {
    if (!registry.service('paths').isAllowed(path)) {
      throw new UserFacingError(
        'This folder is not open in the app. Use Choose folder to open it.',
      );
    }
  };

  // ---- Sites ----

  registry.handle('transfer:sites:list', () => sites.list());

  registry.handle('transfer:sites:save', async (request) => {
    const site = transferSiteSchema.parse(request.site);
    const existing = await sites.get(site.id);
    let hasPassword = existing?.hasPassword ?? false;
    if (request.password !== undefined) {
      const secrets = usableSecrets();
      if (!secrets)
        throw new UserFacingError('Passwords cannot be saved now: the vault is locked or missing');
      if (request.password === null) await secrets.delete(sitePasswordKey(site.id));
      else await secrets.set(sitePasswordKey(site.id), request.password);
      hasPassword = request.password !== null;
    }
    const saved = await sites.save(site, hasPassword);
    broadcastSitesChanged();
    return saved;
  });

  registry.handle('transfer:sites:delete', async (request) => {
    const existing = await sites.get(request.id);
    if (!existing) return;
    const store = secretStore();
    if (store) {
      if (!store.available() && existing.hasPassword) {
        throw new UserFacingError(
          'Unlock the vault first, so the saved password can be deleted too',
        );
      }
      if (store.available()) await store.deletePrefix(`transfer:${request.id}:`);
    }
    await sites.delete(request.id);
    broadcastSitesChanged();
  });

  const siteWriter: TransferSiteWriter = {
    list: () => sites.list(),
    async add(site: TransferSite, secrets: { password?: string }) {
      const parsed = transferSiteSchema.parse(site);
      if (await sites.get(parsed.id)) throw new Error(`An FTP site with id ${parsed.id} exists`);
      let secretsSaved = 0;
      const store = usableSecrets();
      if (secrets.password !== undefined && store) {
        await store.set(sitePasswordKey(parsed.id), secrets.password);
        secretsSaved = 1;
      }
      await sites.save(parsed, secretsSaved > 0);
      broadcastSitesChanged();
      return { secretsSaved };
    },
  };
  registry.provide('transferSites', siteWriter);

  // ---- FTP connections ----

  registry.handle('ftp:connect', (request, sender) =>
    connections.open(ftpTargetSchema.parse(request.target), sender.windowId),
  );

  registry.handle('ftp:answer', (request, sender) => {
    connections.answer(
      request.connectionId,
      request.promptId,
      ftpPromptAnswerSchema.parse(request.answer),
      sender.windowId,
    );
  });

  registry.handle('ftp:attach', (request, sender) =>
    connections.attach(request.connectionId, sender.windowId),
  );

  registry.handle('ftp:disconnect', (request, sender) => {
    connections.disconnect(request.connectionId, sender.windowId);
  });

  registry.handle('ftp:certificates:forget', async (request) => ({
    removed: await certificates.forget(serverKey(request.host, request.port)),
  }));

  // ---- Remote file operations ----

  const call = async (
    connectionId: string,
    fsCall: Parameters<EngineLink['call']>[1],
  ): Promise<unknown> => {
    requireConnection(connectionId);
    return asFileError(() => link.call(connectionId, fsCall));
  };

  registry.handle('transfer:fs:realpath', async (request) => {
    const value = realpathValue.parse(
      await call(request.connectionId, { op: 'realpath', path: request.path }),
    );
    return { path: typeof value === 'string' ? value : value.path };
  });

  registry.handle('transfer:fs:list', async (request) =>
    listValueSchema.parse(await call(request.connectionId, { op: 'list', path: request.path })),
  );

  registry.handle('transfer:fs:mkdir', async (request) => {
    await call(request.connectionId, { op: 'mkdir', path: request.path });
  });

  registry.handle('transfer:fs:rename', async (request) => {
    await call(request.connectionId, { op: 'rename', from: request.from, to: request.to });
  });

  registry.handle('transfer:fs:delete', async (request) => {
    await call(request.connectionId, { op: 'delete', paths: request.paths });
  });

  // ---- Local pane ----

  registry.handle('transfer:local:list', (request) => {
    requireAllowed(request.path);
    return asFileError(() => listLocalFolder(request.path));
  });

  registry.handle('transfer:local:pickFolder', async (request, sender) => {
    const paths = registry.service('paths');
    const start =
      request.defaultPath !== undefined && paths.isAllowed(request.defaultPath)
        ? request.defaultPath
        : undefined;
    const picked = await deps.pickFolder(sender.windowId, start);
    if (picked === null) return { path: null };
    paths.grant(picked);
    return { path: picked };
  });

  // ---- Queue ----

  registry.handle('transfer:queue:add', (request) => {
    if (request.direction === 'upload') {
      for (const source of request.sources) requireAllowed(source);
    } else {
      requireAllowed(request.targetDir);
    }
    let server = connections.server(request.connectionId);
    if (server === null) {
      const label = link.sshLabel(request.connectionId);
      if (label === null) throw new Error('Unknown connection');
      server = `${label} (SFTP)`;
    }
    const batchId = newId();
    link.post({
      type: 'queueAdd',
      batchId,
      connectionId: request.connectionId,
      server,
      direction: request.direction,
      sources: request.sources,
      targetDir: request.targetDir,
    });
    return { batchId };
  });

  registry.handle('transfer:queue:list', () => {
    link.start();
    return queue.list();
  });

  registry.handle('transfer:queue:control', (request) => {
    if (request.action === 'remove') {
      const removed = queue.removeOrphans(request.jobIds);
      relayQueue({ jobs: [], removed });
    }
    link.post({
      type: 'queueControl',
      action: request.action,
      ...(request.jobIds !== undefined ? { jobIds: request.jobIds } : {}),
    });
  });

  // A reconnected transfer tab asks for this. Main decides on its own whether
  // the two connections reach the same server and both belong to the asking
  // window, so a renderer cannot move jobs to a server they were not meant
  // for, or onto another window's connection.
  registry.handle('transfer:queue:rebind', (request, sender) => {
    if (!link.sameSshTarget(request.from, request.to, sender.windowId)) return { rebound: false };
    link.post({ type: 'queueRebind', from: request.from, to: request.to });
    return { rebound: true };
  });

  // ---- Remote editing ----

  registry.handle('transfer:edit:open', (request, sender) => {
    requireConnection(request.connectionId);
    return asFileError(() =>
      remoteEdits.open(request.connectionId, request.remotePath, sender.windowId),
    );
  });

  registry.handle('transfer:edit:resolve', (request, sender) =>
    remoteEdits.resolve(request.editId, request.action, sender.windowId),
  );

  deps.onWindowClosed((windowId) => connections.detachWindow(windowId));
  // Quitting ends every connection, so their local copies go too.
  registry.onShutdown(() => remoteEdits.closeAll());

  const swept = remoteEdits
    .sweep((deps.now ?? Date.now)())
    .then(() => undefined)
    .catch((error: unknown) => {
      console.error('Could not clean up old remote-edit copies:', error);
    });

  return { ftp: connections, edits: remoteEdits, queue, swept };
}
