import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import {
  formatAddress,
  ftpsSecurity,
  LINKS_RECENT_ENABLED_KEY,
  linksRecentEnabledSetting,
  MAX_RECENT_ADDRESSES,
  parseAddress,
  recentAddressSchema,
  type LinkAddress,
  type LinkResolution,
  type MainRegistry,
  type RecentAddress,
  type SavedSessionRef,
  type SettingsStore,
  type SshProfile,
  type TransferSite,
  type VncProfile,
} from '@boafodesk/contracts';
import { writeFileAtomic } from './atomic-file';

const recentFileSchemaV1 = z.object({
  version: z.literal(1),
  addresses: z.array(recentAddressSchema).max(MAX_RECENT_ADDRESSES),
});

/**
 * The Connect to recent addresses, newest first, in user data. Entries are
 * canonical addresses (formatAddress), so they never hold a password, a query
 * or a fragment. Writes go through a temporary file and a rename.
 */
export class RecentAddressStore {
  private addresses: RecentAddress[] = [];
  private enabled = true;
  private writes: Promise<void> = Promise.resolve();

  constructor(private readonly file: string) {}

  async load(): Promise<void> {
    let raw: string;
    try {
      raw = await readFile(this.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    const parsed = recentFileSchemaV1.safeParse(JSON.parse(raw));
    if (!parsed.success) throw new Error(`Unexpected content in ${this.file}`);
    this.addresses = parsed.data.addresses;
  }

  list(): readonly RecentAddress[] {
    return this.enabled ? [...this.addresses] : [];
  }

  /** Turning the list off clears it. */
  async setEnabled(enabled: boolean): Promise<void> {
    this.enabled = enabled;
    if (!enabled) await this.clear();
  }

  async add(address: LinkAddress): Promise<void> {
    if (!this.enabled) return;
    const entry: RecentAddress = { text: formatAddress(address), kind: address.kind };
    const rest = this.addresses.filter((item) => item.text !== entry.text);
    this.addresses = [entry, ...rest].slice(0, MAX_RECENT_ADDRESSES);
    await this.save();
  }

  async clear(): Promise<void> {
    if (this.addresses.length === 0) return;
    this.addresses = [];
    await this.save();
  }

  /** Resolves once every write started so far is on disk. */
  flush(): Promise<void> {
    return this.writes;
  }

  private save(): Promise<void> {
    const text = JSON.stringify({ version: 1, addresses: this.addresses });
    const next = this.writes.then(() => writeFileAtomic(this.file, text));
    // A failed write must not stop later ones; the caller still sees the error.
    this.writes = next.catch(() => undefined);
    return next;
  }
}

/** Saved sessions that an address can match. */
export interface SavedSessions {
  sshProfiles(): Promise<readonly SshProfile[]>;
  transferSites(): Promise<readonly TransferSite[]>;
  vncProfiles(): Promise<readonly VncProfile[]>;
}

/** A saved host in the form parseAddress gives, or null when it is not a plain host. */
function savedHost(host: string): string | null {
  const text = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  const parsed = parseAddress(text, 'ssh');
  return parsed.ok ? parsed.address.host : null;
}

/** The single entry in `list`, or null when there are none or more than one. */
function only<T extends { id: string; name: string }>(list: readonly T[]): SavedSessionRef | null {
  const [first, ...rest] = list;
  return first && rest.length === 0 ? { id: first.id, name: first.name } : null;
}

/**
 * Matches a user name: an address with a user matches only a saved session
 * with that exact user; an address without one matches any.
 */
function sameUser(address: LinkAddress, username: string | undefined): boolean {
  return address.user === null || username === address.user;
}

/**
 * The saved session an address may use at once, or null. It matches only
 * when exactly one saved session has the same host, port and (when the
 * address names one) user, so a session's secrets never go to another host.
 */
export async function matchSession(
  address: LinkAddress,
  saved: SavedSessions,
): Promise<SavedSessionRef | null> {
  switch (address.kind) {
    case 'ssh':
    case 'sftp': {
      const profiles = await saved.sshProfiles();
      return only(
        profiles.filter(
          (p) =>
            savedHost(p.host) === address.host &&
            p.port === address.port &&
            sameUser(address, p.username),
        ),
      );
    }
    case 'ftp':
    case 'ftps': {
      const security = ftpsSecurity(address);
      const sites = await saved.transferSites();
      return only(
        sites.filter(
          (s) =>
            savedHost(s.host) === address.host &&
            (s.port ?? (s.security === 'implicit' ? 990 : 21)) === address.port &&
            s.security === security &&
            sameUser(address, s.username),
        ),
      );
    }
    case 'vnc': {
      const profiles = await saved.vncProfiles();
      return only(
        profiles.filter((p) => savedHost(p.host) === address.host && p.port === address.port),
      );
    }
    case 'http':
    case 'https':
      return null;
  }
}

/** For a VNC address: the one saved SSH session for the same host, to tunnel through. */
export async function suggestTunnel(
  address: LinkAddress,
  saved: SavedSessions,
): Promise<SavedSessionRef | null> {
  if (address.kind !== 'vnc') return null;
  const profiles = await saved.sshProfiles();
  return only(profiles.filter((p) => savedHost(p.host) === address.host));
}

/** Parses an address and matches it to saved sessions. */
export async function resolveLink(
  text: string,
  kind: LinkAddress['kind'] | undefined,
  saved: SavedSessions,
): Promise<LinkResolution> {
  const parsed = parseAddress(text, kind);
  if (!parsed.ok) return parsed;
  const session = await matchSession(parsed.address, saved);
  return {
    ok: true,
    address: parsed.address,
    text: formatAddress(parsed.address),
    credentialsStripped: parsed.credentialsStripped,
    queryDropped: parsed.queryDropped,
    session,
    tunnel: session ? null : await suggestTunnel(parsed.address, saved),
  };
}

/** Registers link:resolve and the Connect to recent list (M5.10). */
export function registerLinks(
  registry: MainRegistry,
  settings: SettingsStore,
  recent: RecentAddressStore,
): void {
  registry.registerSetting(linksRecentEnabledSetting);
  const saved: SavedSessions = {
    sshProfiles: () => registry.service('sshProfiles').list(),
    transferSites: () => registry.service('transferSites').list(),
    vncProfiles: () => registry.service('vncProfiles').list(),
  };

  registry.onReady(async () => {
    await recent.setEnabled(settings.get<boolean>(LINKS_RECENT_ENABLED_KEY));
    settings.onChange(LINKS_RECENT_ENABLED_KEY, (value) => {
      recent.setEnabled(value === true).catch((error: unknown) => {
        console.error('[links] Could not update the recent addresses:', error);
      });
    });
  });

  registry.handle('link:resolve', async (request) => {
    const result = await resolveLink(request.text, request.kind, saved);
    if (result.ok && request.remember) await recent.add(result.address);
    return result;
  });
  registry.handle('link:recent:list', () => [...recent.list()]);
  registry.handle('link:recent:clear', () => recent.clear());
  registry.onShutdown(() => recent.flush());
}
