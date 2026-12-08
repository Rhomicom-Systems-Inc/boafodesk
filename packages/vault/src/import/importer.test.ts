import { describe, expect, it, vi } from 'vitest';
import type {
  ImportSource,
  SshProfile,
  SshProfileWriter,
  TransferSite,
  TransferSiteWriter,
} from '@boafodesk/contracts';
import { sshProfileSchema, transferSiteSchema } from '@boafodesk/contracts';
import { ImportFormatError } from './common';
import { fixture } from './fixture';
import { detectSources, runImport, type ImporterDeps } from './importer';
import { defaultLocations } from './locations';

const sender = { windowId: 1 };

interface Setup {
  platform?: NodeJS.Platform;
  files?: Record<string, string | Uint8Array>;
  dirs?: Record<string, string[]>;
  registry?: string | Error;
  picked?: string | null;
  existingProfiles?: SshProfile[];
  existingSites?: TransferSite[];
  secretsSaved?: number;
}

function setup(options: Setup = {}) {
  const files = options.files ?? {};
  const dirs = options.dirs ?? {};
  const profiles: { profile: SshProfile; secrets: { password?: string } }[] = [];
  const sites: { site: TransferSite; secrets: { password?: string } }[] = [];
  const secretsSaved = options.secretsSaved;
  const sshProfiles: SshProfileWriter = {
    list: async () => options.existingProfiles ?? [],
    add: async (profile, secrets) => {
      profiles.push({ profile, secrets });
      return { secretsSaved: secrets.password === undefined ? 0 : (secretsSaved ?? 1) };
    },
  };
  const transferSites: TransferSiteWriter = {
    list: async () => options.existingSites ?? [],
    add: async (site, secrets) => {
      sites.push({ site, secrets });
      return { secretsSaved: secrets.password === undefined ? 0 : (secretsSaved ?? 1) };
    },
  };
  let counter = 0;
  const pickPath = vi.fn(async (_source: ImportSource) => options.picked ?? null);
  const deps: ImporterDeps = {
    platform: options.platform ?? 'darwin',
    env: { APPDATA: 'C:\\Users\\me\\AppData\\Roaming' },
    home: options.platform === 'win32' ? 'C:\\Users\\me' : '/Users/me',
    readFile: async (path, maxBytes) => {
      const data = files[path];
      if (data === undefined) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
      if (bytes.byteLength > maxBytes) throw new ImportFormatError('The file is too large.');
      return bytes;
    },
    listDir: async (path) => dirs[path] ?? [],
    pathKind: async (path) => (path in dirs ? 'dir' : path in files ? 'file' : null),
    queryPuttyRegistry: async () => {
      if (options.registry instanceof Error) throw options.registry;
      return options.registry ?? '';
    },
    pickPath,
    writers: () => ({ sshProfiles, transferSites }),
    newId: () => `id-${++counter}`,
  };
  return { deps, profiles, sites, pickPath };
}

const FZ = '/Users/me/.config/filezilla/sitemanager.xml';
const TABBY = '/Users/me/Library/Application Support/tabby/config.yaml';

describe('default locations', () => {
  const where = (platform: NodeJS.Platform, env: Record<string, string> = {}) => ({
    platform,
    env,
    home: platform === 'win32' ? 'C:\\Users\\me' : '/home/me',
  });

  it('knows each format on each OS', () => {
    expect(defaultLocations('tabby', where('darwin'))).toEqual([
      { kind: 'path', path: '/home/me/Library/Application Support/tabby/config.yaml' },
    ]);
    expect(defaultLocations('tabby', where('linux', { XDG_CONFIG_HOME: '/x' }))).toEqual([
      { kind: 'path', path: '/x/tabby/config.yaml' },
      { kind: 'path', path: '/home/me/.config/tabby/config.yaml' },
    ]);
    expect(defaultLocations('tabby', where('win32', { APPDATA: 'C:\\A' }))).toEqual([
      { kind: 'path', path: 'C:\\A\\tabby\\config.yaml' },
    ]);
    expect(defaultLocations('putty', where('win32'))).toEqual([{ kind: 'registry' }]);
    expect(defaultLocations('putty', where('linux'))).toEqual([
      { kind: 'path', path: '/home/me/.putty/sessions' },
    ]);
    expect(defaultLocations('mobaxterm', where('win32', { APPDATA: 'C:\\A' }))).toEqual([
      { kind: 'path', path: 'C:\\A\\MobaXterm\\MobaXterm.ini' },
      { kind: 'path', path: 'C:\\Users\\me\\Documents\\MobaXterm\\MobaXterm.ini' },
    ]);
    expect(defaultLocations('mobaxterm', where('linux'))).toEqual([]);
    expect(defaultLocations('filezilla', where('win32', { APPDATA: 'C:\\A' }))).toEqual([
      { kind: 'path', path: 'C:\\A\\FileZilla\\sitemanager.xml' },
    ]);
    expect(defaultLocations('filezilla', where('darwin'))).toEqual([
      { kind: 'path', path: '/home/me/.config/filezilla/sitemanager.xml' },
    ]);
  });
});

describe('detectSources', () => {
  it('lists found files with their entry counts', async () => {
    const { deps } = setup({
      files: { [FZ]: fixture('sitemanager.xml'), [TABBY]: fixture('tabby-config.yaml') },
    });
    expect(await detectSources(deps)).toEqual([
      { source: 'filezilla', location: FZ, entries: 6 },
      { source: 'tabby', location: TABBY, entries: 4 },
    ]);
  });

  it('leaves out a malformed or unreadable file and still reports the others', async () => {
    const { deps } = setup({ files: { [FZ]: '<broken', [TABBY]: fixture('tabby-config.yaml') } });
    expect(await detectSources(deps)).toEqual([{ source: 'tabby', location: TABBY, entries: 4 }]);
  });

  it('reads PuTTY sessions from a folder', async () => {
    const dir = '/Users/me/.putty/sessions';
    const { deps } = setup({
      dirs: { [dir]: ['Build%20server', 'Router', '.hidden'] },
      files: {
        [`${dir}/Build%20server`]: fixture('putty-session-server.txt'),
        [`${dir}/Router`]: fixture('putty-session-telnet.txt'),
      },
    });
    expect(await detectSources(deps)).toEqual([{ source: 'putty', location: dir, entries: 1 }]);
  });

  it('reads PuTTY sessions from the registry on Windows, and survives a missing key', async () => {
    const found = setup({ platform: 'win32', registry: fixture('putty-registry.txt') });
    expect(await detectSources(found.deps)).toEqual([
      {
        source: 'putty',
        location: 'HKCU\\Software\\SimonTatham\\PuTTY\\Sessions',
        entries: 1,
      },
    ]);
    const missing = setup({ platform: 'win32', registry: new Error('not found') });
    expect(await detectSources(missing.deps)).toEqual([]);
  });

  it('finds a second MobaXterm location', async () => {
    const path = 'C:\\Users\\me\\Documents\\MobaXterm\\MobaXterm.ini';
    const { deps } = setup({ platform: 'win32', files: { [path]: fixture('MobaXterm.ini') } });
    expect(await detectSources(deps)).toEqual([
      { source: 'mobaxterm', location: path, entries: 6 },
    ]);
  });
});

describe('runImport', () => {
  it('saves ssh and ftp entries with valid objects and their passwords', async () => {
    const { deps, profiles, sites } = setup({ files: { [FZ]: fixture('sitemanager.xml') } });
    const result = await runImport(deps, { source: 'filezilla', file: 'default' }, sender);
    expect(result).toMatchObject({ sshProfiles: 1, transferSites: 5, secrets: 3 });
    expect(profiles).toHaveLength(1);
    const { profile, secrets } = profiles[0]!;
    expect(sshProfileSchema.parse(profile)).toEqual(profile);
    expect(profile).toMatchObject({
      id: 'id-2',
      name: 'Deploy box',
      folder: 'Production',
      host: 'sftp.example.com',
      port: 2222,
      username: 'deploy',
      identityFile: '/home/me/.ssh/id_ed25519',
      useAgent: true,
      keepAliveInterval: 30,
      forwards: [],
      jumpHosts: [],
    });
    expect(secrets).toEqual({ password: 'pässwörd' });
    for (const { site } of sites) expect(transferSiteSchema.parse(site)).toEqual(site);
    expect(sites.map((s) => s.site.security)).toEqual([
      'none',
      'implicit',
      'explicit',
      'implicit',
      'none',
    ]);
    expect(result?.skipped.map((s) => s.name)).toEqual([
      'Explicit with master password',
      'Bucket',
      'No host',
    ]);
  });

  it('maps a Tabby jump host', async () => {
    const { deps, profiles } = setup({ files: { [TABBY]: fixture('tabby-config.yaml') } });
    await runImport(deps, { source: 'tabby', file: 'default' }, sender);
    const db = profiles.find((p) => p.profile.name === 'Database')!.profile;
    expect(db.jumpHosts).toEqual([{ host: 'bastion.example.com', port: 2222, username: 'jump' }]);
  });

  it('skips entries that already exist, including across kinds of port default', async () => {
    const existing = sshProfileSchema.parse({
      id: 'old',
      name: 'Old',
      host: 'SFTP.example.com',
      port: 2222,
      username: 'deploy',
    });
    const site = transferSiteSchema.parse({
      id: 'oldsite',
      name: 'Old site',
      host: 'files.kunde.example',
      security: 'implicit',
      username: 'kunde',
    });
    const { deps, profiles, sites } = setup({
      files: { [FZ]: fixture('sitemanager.xml') },
      existingProfiles: [existing],
      existingSites: [site],
    });
    const result = await runImport(deps, { source: 'filezilla', file: 'default' }, sender);
    expect(profiles).toHaveLength(0);
    expect(sites).toHaveLength(4);
    expect(result?.skipped).toContainEqual({ name: 'Deploy box', reason: 'already exists' });
    expect(result?.skipped).toContainEqual({
      name: 'Kunde Übertragung 日本',
      reason: 'already exists',
    });
  });

  it('skips a duplicate earlier in the same import', async () => {
    const ini = [
      '[Bookmarks]',
      'SubRep=',
      'a=#109#0%h.example.com%22%u%',
      'b=#109#0%h.example.com%22%u%',
      'c=#109#0%h.example.com%22%other%',
    ].join('\n');
    const { deps, profiles } = setup({ platform: 'win32', files: { 'C:\\x.ini': ini } });
    deps.pickPath = async () => 'C:\\x.ini';
    const result = await runImport(deps, { source: 'mobaxterm', file: 'pick' }, sender);
    expect(profiles.map((p) => p.profile.name)).toEqual(['a', 'c']);
    expect(result?.skipped).toEqual([{ name: 'b', reason: 'already exists' }]);
  });

  it('adds one note when the vault could not save passwords', async () => {
    const { deps } = setup({ files: { [FZ]: fixture('sitemanager.xml') }, secretsSaved: 0 });
    const result = await runImport(deps, { source: 'filezilla', file: 'default' }, sender);
    expect(result?.secrets).toBe(0);
    const note = result?.skipped.at(-1);
    expect(note).toEqual({
      name: '3 passwords',
      reason: expect.stringContaining('vault is locked or unavailable'),
    });
    expect(JSON.stringify(result)).not.toContain('secret1');
  });

  it('returns null when the file dialog is cancelled', async () => {
    const { deps, pickPath, profiles } = setup({ picked: null });
    expect(await runImport(deps, { source: 'tabby', file: 'pick' }, sender)).toBeNull();
    expect(pickPath).toHaveBeenCalledWith('tabby', sender);
    expect(profiles).toHaveLength(0);
  });

  it('reads a picked file or folder', async () => {
    const { deps, profiles } = setup({
      picked: '/tmp/sessions/Build%20server',
      files: { '/tmp/sessions/Build%20server': fixture('putty-session-server.txt') },
    });
    const result = await runImport(deps, { source: 'putty', file: 'pick' }, sender);
    expect(result?.sshProfiles).toBe(1);
    expect(profiles[0]?.profile.name).toBe('Build server');
  });

  it('fails with a message when no default file exists or the file is malformed', async () => {
    const none = setup();
    await expect(
      runImport(none.deps, { source: 'filezilla', file: 'default' }, sender),
    ).rejects.toThrow(/No FileZilla file was found/);
    const bad = setup({ files: { [FZ]: '<nope' } });
    await expect(
      runImport(bad.deps, { source: 'filezilla', file: 'default' }, sender),
    ).rejects.toThrow(/FileZilla: The file is not valid XML/);
  });

  it('reports an entry the writer rejects and continues', async () => {
    const { deps, profiles } = setup({ files: { [TABBY]: fixture('tabby-config.yaml') } });
    const writers = deps.writers();
    let calls = 0;
    deps.writers = () => ({
      ...writers,
      sshProfiles: {
        list: writers.sshProfiles.list,
        add: async (profile, secrets) => {
          if (++calls === 1) throw new Error('disk full');
          return writers.sshProfiles.add(profile, secrets);
        },
      },
    });
    const result = await runImport(deps, { source: 'tabby', file: 'default' }, sender);
    expect(result?.skipped).toContainEqual({
      name: 'Bastion',
      reason: 'The entry could not be saved: disk full',
    });
    expect(profiles).toHaveLength(3);
  });

  it('skips an entry whose values do not fit the schema, naming fields not values', async () => {
    const yaml = `profiles:\n  - {type: ssh, name: n, options: {host: "${'h'.repeat(300)}"}}\n`;
    const { deps } = setup({ files: { [TABBY]: yaml } });
    const result = await runImport(deps, { source: 'tabby', file: 'default' }, sender);
    expect(result?.sshProfiles).toBe(0);
    expect(result?.skipped).toEqual([{ name: 'n', reason: 'These values are not valid: host.' }]);
  });
});
