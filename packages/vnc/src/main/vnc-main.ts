import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import {
  invokeChannels,
  UserFacingError,
  VNC_CLIPBOARD_MAX,
  vncProfileSchema,
  vncPromptAnswerSchema,
  vncSessionOptionsSchema,
  type MainRegistry,
  type SecretStore,
} from '@boafodesk/contracts';
import { VncProfileStore } from './profile-store';
import {
  endpointChanged,
  labelMatches,
  passwordFor,
  passwordKey,
  storePassword,
  targetBinding,
  type SshProfileLookup,
  type VncEndpoint,
} from './saved-password';
import { serverLabel, VncSessions, type PortPair } from './sessions';

/** Everything the VNC main module needs from Electron, injected so tests can run it. */
export interface VncMainDeps {
  readonly userData: string;
  /** Sends vnc:profilesChanged to every window. */
  broadcastProfilesChanged(): void;
  /** Calls `listener` with the id of each window that closes. */
  onWindowClosed(listener: (windowId: number) => void): void;
  /** A new MessageChannelMain. */
  createChannel(): PortPair;
  /** This computer's clipboard, as Electron's clipboard module gives it. */
  readonly clipboard: { readText(): Promise<string>; writeText(text: string): Promise<void> };
  readonly newId?: () => string;
  readonly detachGraceMs?: number;
}

export const PROFILES_FILE = 'vnc-profiles.json';

/** Registers every vnc:* handler. Returns the sessions for tests. */
export function registerVncMain(registry: MainRegistry, deps: VncMainDeps): VncSessions {
  const profiles = new VncProfileStore(join(deps.userData, PROFILES_FILE));
  registry.provide('vncProfiles', { list: () => profiles.list() });
  const newId = deps.newId ?? randomUUID;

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

  const lookupSsh: SshProfileLookup = async (sshProfileId) => {
    let writer;
    try {
      writer = registry.service('sshProfiles');
    } catch {
      // registry.service throws only when no module provides the service.
      return null;
    }
    const found = (await writer.list()).find((profile) => profile.id === sshProfileId);
    return found ? { host: found.host, port: found.port } : null;
  };

  const sessions = new VncSessions({
    remoteHost: () => registry.service('remoteHost'),
    send: (windowId, channel, payload) => registry.send(windowId, channel, payload),
    sendPort: (windowId, sessionId, port) =>
      registry.sendPort(windowId, 'vnc:port', { sessionId }, port),
    createChannel: () => deps.createChannel(),
    newId,
    async savedPassword(profileId, target) {
      const store = usableSecrets();
      return store ? passwordFor(store, profileId, target) : null;
    },
    async savePassword(profileId, target, password) {
      const store = usableSecrets();
      if (!store) return;
      // Only for a profile that still exists and still goes to the same place.
      const profile = await profiles.get(profileId);
      if (!profile || (await targetBinding(profile, lookupSsh)) !== target) return;
      await storePassword(store, profileId, password, target);
      await profiles.setHasPassword(profileId, true);
      deps.broadcastProfilesChanged();
    },
    ...(deps.detachGraceMs !== undefined ? { detachGraceMs: deps.detachGraceMs } : {}),
  });

  registry.handle('vnc:profiles:list', async () => {
    const list = await profiles.list();
    const store = usableSecrets();
    if (!store) return list;
    // The vault is the truth when it can be read; the file's flag covers a locked vault.
    for (const profile of list) {
      profile.hasPassword = (await store.get(passwordKey(profile.id))) !== null;
    }
    return list;
  });

  registry.handle('vnc:profiles:save', async (request) => {
    const profile = vncProfileSchema.parse(request.profile);
    const existing = await profiles.get(profile.id);
    let hasPassword = existing?.hasPassword ?? false;
    const moved = existing !== null && endpointChanged(existing, profile);
    if (request.password !== undefined || moved) {
      const store = usableSecrets();
      if (store) {
        if (typeof request.password === 'string') {
          const target = await targetBinding(profile, lookupSsh);
          if (target === null) {
            throw new UserFacingError(
              'The SSH profile this connection goes through no longer exists',
            );
          }
          await storePassword(store, profile.id, request.password, target);
          hasPassword = true;
        } else {
          await store.delete(passwordKey(profile.id));
          hasPassword = false;
        }
        sessions.forgetRefused(profile.id);
      } else if (request.password !== undefined || hasPassword) {
        throw new UserFacingError(
          'Passwords cannot be changed now: the vault is locked or missing',
        );
      }
    }
    const saved = await profiles.save(profile, hasPassword);
    deps.broadcastProfilesChanged();
    return saved;
  });

  registry.handle('vnc:profiles:delete', async (request) => {
    const existing = await profiles.get(request.profileId);
    if (!existing) return;
    const store = secretStore();
    if (store) {
      if (!store.available() && existing.hasPassword) {
        throw new UserFacingError(
          'Unlock the vault first, so the saved password can be deleted too',
        );
      }
      if (store.available()) await store.delete(passwordKey(request.profileId));
    }
    await profiles.delete(request.profileId);
    sessions.forgetRefused(request.profileId);
    deps.broadcastProfilesChanged();
  });

  registry.handle('vnc:connect', async (raw, sender) => {
    const request = invokeChannels['vnc:connect'].request.parse(raw);
    const target = request.target;
    let endpoint: VncEndpoint;
    let profileId: string | null = null;
    let title: string;
    if ('profileId' in target) {
      const profile = await profiles.get(target.profileId);
      if (!profile) throw new UserFacingError('This saved VNC connection no longer exists');
      endpoint = profile;
      profileId = profile.id;
      title = profile.name;
    } else {
      endpoint = target;
      title = serverLabel(target);
    }
    let tunnelId: string | null = null;
    if (endpoint.route.kind === 'ssh') {
      if (!request.tunnel) throw new UserFacingError('Connect to the SSH server first');
      tunnelId = request.tunnel.sshConnectionId;
      if (!registry.service('remoteHost').sshConnectionReady(tunnelId, sender.windowId)) {
        throw new UserFacingError('The SSH connection for this VNC session is not ready');
      }
    } else if (request.tunnel) {
      throw new Error('A direct VNC connection does not take an SSH connection');
    }
    let binding = profileId !== null ? await targetBinding(endpoint, lookupSsh) : null;
    if (binding !== null && endpoint.route.kind === 'ssh' && tunnelId !== null) {
      // The tunnel must reach the SSH server the password was bound to, or the
      // password is neither sent on its own nor saved in this session.
      const label = registry.service('remoteHost').sshConnectionLabel(tunnelId);
      if (!labelMatches(label, await lookupSsh(endpoint.route.sshProfileId))) binding = null;
    }
    const sessionId = sessions.open({
      windowId: sender.windowId,
      endpoint: { host: endpoint.host, port: endpoint.port, route: endpoint.route },
      tunnelId,
      profileId,
      target: binding,
    });
    return { sessionId, title };
  });

  registry.handle('vnc:answer', (request, sender) => {
    sessions.answer(
      request.sessionId,
      request.promptId,
      vncPromptAnswerSchema.parse(request.answer),
      sender.windowId,
    );
  });

  registry.handle('vnc:attach', (request, sender) =>
    sessions.attach(request.sessionId, sender.windowId),
  );

  registry.handle('vnc:options', (request, sender) => {
    sessions.setOptions(
      request.sessionId,
      vncSessionOptionsSchema.parse(request.options),
      sender.windowId,
    );
  });

  registry.handle('vnc:disconnect', (request, sender) => {
    sessions.disconnect(request.sessionId, sender.windowId);
  });

  registry.handle('vnc:clipboard:read', async (request, sender) => {
    if (!sessions.clipboardToServer(request.sessionId, sender.windowId)) return { text: null };
    const text = await deps.clipboard.readText();
    return { text: text === '' || text.length > VNC_CLIPBOARD_MAX ? null : text };
  });

  registry.handle('vnc:clipboard:write', async (request, sender) => {
    sessions.requireOwner(request.sessionId, sender.windowId);
    if (request.text.length > VNC_CLIPBOARD_MAX) throw new Error('The clipboard text is too long');
    await deps.clipboard.writeText(request.text);
  });

  deps.onWindowClosed((windowId) => sessions.windowClosed(windowId));
  return sessions;
}
