import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  invokeChannels,
  parseAddress,
  sshProfileSchema,
  transferSiteSchema,
  vncProfileSchema,
  type SshProfile,
  type TransferSite,
  type VncProfile,
} from '@boafodesk/contracts';
import { RecentAddressStore, resolveLink, type SavedSessions } from './links-main';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'kd-links-'));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function ssh(id: string, host: string, port = 22, username?: string): SshProfile {
  return sshProfileSchema.parse({ id, name: `Session ${id}`, host, port, username });
}

function site(
  id: string,
  host: string,
  security: TransferSite['security'],
  port?: number,
): TransferSite {
  return transferSiteSchema.parse({ id, name: `Site ${id}`, host, port, security });
}

function vnc(id: string, host: string, port = 5900): VncProfile {
  return vncProfileSchema.parse({
    id,
    name: `Screen ${id}`,
    host,
    port,
    route: { kind: 'direct' },
  });
}

function saved(
  profiles: SshProfile[],
  sites: TransferSite[] = [],
  screens: VncProfile[] = [],
): SavedSessions {
  return {
    sshProfiles: async () => profiles,
    transferSites: async () => sites,
    vncProfiles: async () => screens,
  };
}

async function sessionFor(text: string, sessions: SavedSessions): Promise<string | null> {
  const result = await resolveLink(text, undefined, sessions);
  if (!result.ok) throw new Error(result.error);
  return result.session?.id ?? null;
}

describe('resolveLink session matching', () => {
  it('never uses a session for host A on host B with the same port', async () => {
    const sessions = saved([ssh('a', 'host-a.example', 22, 'me')]);
    expect(await sessionFor('ssh://me@host-a.example', sessions)).toBe('a');
    expect(await sessionFor('ssh://me@host-b.example', sessions)).toBeNull();
    expect(await sessionFor('ssh://host-b.example', sessions)).toBeNull();
  });

  it('needs the same port and, when given, the same user', async () => {
    const sessions = saved([ssh('a', 'host', 22, 'me')]);
    expect(await sessionFor('ssh://host:2222', sessions)).toBeNull();
    expect(await sessionFor('ssh://you@host', sessions)).toBeNull();
    expect(await sessionFor('ssh://host', sessions)).toBe('a');
    expect(await sessionFor('sftp://me@host/var', sessions)).toBe('a');
  });

  it('does not match a session without a user to an address with one', async () => {
    expect(await sessionFor('ssh://me@host', saved([ssh('a', 'host')]))).toBeNull();
  });

  it('does not pick between two sessions for the same host and port', async () => {
    const sessions = saved([ssh('a', 'host', 22, 'me'), ssh('b', 'host', 22, 'you')]);
    expect(await sessionFor('ssh://host', sessions)).toBeNull();
    expect(await sessionFor('ssh://you@host', sessions)).toBe('b');
  });

  it('compares saved hosts in the canonical form', async () => {
    const sessions = saved([ssh('a', 'Bücher.Example'), ssh('v6', 'FE80::1')]);
    expect(await sessionFor('ssh://xn--bcher-kva.example', sessions)).toBe('a');
    expect(await sessionFor('ssh://[fe80::1]', sessions)).toBe('v6');
  });

  it('matches transfer sites by effective port and TLS mode', async () => {
    const sessions = saved(
      [],
      [
        site('plain', 'files', 'none'),
        site('tls', 'tls', 'explicit'),
        site('imp', 'imp', 'implicit'),
      ],
    );
    expect(await sessionFor('ftp://files', sessions)).toBe('plain');
    expect(await sessionFor('ftps://files', sessions)).toBeNull();
    expect(await sessionFor('ftps://tls', sessions)).toBe('tls');
    expect(await sessionFor('ftp://tls', sessions)).toBeNull();
    expect(await sessionFor('ftps://imp:990', sessions)).toBe('imp');
    expect(await sessionFor('ftps://imp', sessions)).toBeNull();
  });

  it('matches VNC profiles by host and port and suggests an SSH tunnel otherwise', async () => {
    const sessions = saved([ssh('jump', '10.0.0.9')], [], [vnc('screen', '10.0.0.9', 5901)]);
    expect(await sessionFor('vnc://10.0.0.9:5901', sessions)).toBe('screen');
    const other = await resolveLink('vnc://10.0.0.9', undefined, sessions);
    expect(other).toMatchObject({ ok: true, session: null, tunnel: { id: 'jump' } });
  });

  it('never matches a web address', async () => {
    expect(await sessionFor('http://host', saved([ssh('a', 'host', 80)]))).toBeNull();
  });

  it('refuses a request that names a saved session', () => {
    const schema = invokeChannels['link:resolve'].request;
    expect(schema.safeParse({ text: 'ssh://host-b', remember: false }).success).toBe(true);
    expect(
      schema.safeParse({ text: 'ssh://host-b', remember: false, profileId: 'a' }).success,
    ).toBe(false);
    expect(
      schema.safeParse({ text: 'ssh://host-b', remember: false, session: { id: 'a' } }).success,
    ).toBe(false);
  });
});

describe('RecentAddressStore', () => {
  const address = (text: string) => {
    const parsed = parseAddress(text);
    if (!parsed.ok) throw new Error(parsed.error);
    return parsed.address;
  };

  it('keeps canonical addresses, newest first, without passwords or queries', async () => {
    const file = join(dir, 'recent-addresses.json');
    const store = new RecentAddressStore(file);
    await store.load();
    await store.add(address('ssh://me:hunter2@host'));
    await store.add(address('https://api.example/v1?api_key=SECRET#x'));
    await store.add(address('ssh://me@host'));
    expect(store.list()).toEqual([
      { text: 'ssh://me@host', kind: 'ssh' },
      { text: 'https://api.example/v1', kind: 'https' },
    ]);
    const raw = readFileSync(file, 'utf8');
    expect(raw).not.toContain('hunter2');
    expect(raw).not.toContain('SECRET');
    const again = new RecentAddressStore(file);
    await again.load();
    expect(again.list()).toEqual(store.list());
  });

  it('clears and stops adding when turned off', async () => {
    const store = new RecentAddressStore(join(dir, 'recent-addresses.json'));
    await store.add(address('ssh://host'));
    await store.setEnabled(false);
    expect(store.list()).toEqual([]);
    await store.add(address('ssh://other'));
    await store.setEnabled(true);
    expect(store.list()).toEqual([]);
  });

  it('refuses a file it cannot read', async () => {
    const file = join(dir, 'recent-addresses.json');
    writeFileSync(file, JSON.stringify({ version: 2, addresses: [] }));
    await expect(new RecentAddressStore(file).load()).rejects.toThrow('Unexpected content');
  });
});
