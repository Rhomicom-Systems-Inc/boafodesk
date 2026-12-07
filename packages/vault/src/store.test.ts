import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { VaultStatus } from '@kentedesk/contracts';
import {
  OS_FILE,
  osEncryptionUsable,
  VAULT_FILE,
  VaultSecretStore,
  type OsEncryption,
  type SecretStoreOptions,
} from './store';
import { fakeOsEncryption, TEST_KDF } from './test-support';

let folder: string;
let exportFolder: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'kd-vault-'));
  exportFolder = await mkdtemp(join(tmpdir(), 'kd-vault-export-'));
});

afterEach(async () => {
  await rm(folder, { recursive: true, force: true });
  await rm(exportFolder, { recursive: true, force: true });
});

function open(
  os: OsEncryption = fakeOsEncryption(),
  extra: Partial<SecretStoreOptions> = {},
): Promise<VaultSecretStore> {
  return VaultSecretStore.open({ folder, os, platform: 'darwin', kdf: TEST_KDF, ...extra });
}

async function exists(name: string): Promise<boolean> {
  return (await readdir(folder)).includes(name);
}

describe('backend selection', () => {
  it('uses the OS store when it is available and no vault exists', async () => {
    const store = await open();
    expect(store.status()).toEqual({
      backend: 'os',
      osAvailable: true,
      vaultExists: false,
      locked: false,
    });
    expect(store.available()).toBe(true);
  });

  it('refuses the Linux basic_text backend and stores nothing', async () => {
    const os = fakeOsEncryption({ linuxBackend: 'basic_text' });
    expect(osEncryptionUsable(os, 'linux')).toBe(false);
    const store = await open(os, { platform: 'linux' });
    expect(store.status()).toMatchObject({ backend: 'none', osAvailable: false });
    expect(store.available()).toBe(false);
    await expect(store.set('k', 'value')).rejects.toThrow(/Create a vault/);
    expect(() => store.seal('data')).toThrow();
    expect(await store.get('k')).toBeNull();
    expect(await readdir(folder)).toEqual([]);
  });

  it('accepts a real Linux key store and ignores the Linux check elsewhere', () => {
    expect(osEncryptionUsable(fakeOsEncryption(), 'linux')).toBe(true);
    const basic = fakeOsEncryption({ linuxBackend: 'basic_text' });
    expect(osEncryptionUsable(basic, 'win32')).toBe(true);
  });

  it('has no backend when encryption is unavailable', async () => {
    const store = await open(fakeOsEncryption({ available: false }));
    expect(store.status().backend).toBe('none');
  });

  it('uses the vault, locked, when a vault file exists', async () => {
    await (await open()).createVault('master password');
    const store = await open();
    expect(store.status()).toEqual({
      backend: 'vault',
      osAvailable: true,
      vaultExists: true,
      locked: true,
    });
    expect(store.available()).toBe(false);
    await expect(store.get('k')).rejects.toThrow('The vault is locked');
  });

  it('refuses a damaged vault file', async () => {
    await writeFile(join(folder, VAULT_FILE), '{"format":"other"}');
    await expect(open()).rejects.toThrow(/vault file is damaged/);
  });
});

describe('OS backend', () => {
  it('saves, reads, deletes by key and by prefix, across restarts', async () => {
    const os = fakeOsEncryption();
    const store = await open(os);
    await store.set('ssh:a:password', 'one');
    await store.set('ssh:a:passphrase', 'two');
    await store.set('ssh:b:password', 'three');
    const reopened = await open(os);
    expect(await reopened.get('ssh:a:password')).toBe('one');
    await reopened.deletePrefix('ssh:a:');
    expect(await reopened.get('ssh:a:passphrase')).toBeNull();
    expect(await reopened.get('ssh:b:password')).toBe('three');
    await reopened.delete('ssh:b:password');
    expect(await exists(OS_FILE)).toBe(false);
  });

  it('keeps writes made at the same time', async () => {
    const os = fakeOsEncryption();
    const store = await open(os);
    await Promise.all(Array.from({ length: 10 }, (_, i) => store.set(`k${i}`, `v${i}`)));
    const reopened = await open(os);
    for (let i = 0; i < 10; i++) expect(await reopened.get(`k${i}`)).toBe(`v${i}`);
  });
});

describe('vault backend', () => {
  it('moves OS secrets into the vault on create and removes the OS file', async () => {
    const os = fakeOsEncryption();
    const store = await open(os);
    await store.set('ssh:a:password', 'moved-secret');
    const status = await store.createVault('master password');
    expect(status).toMatchObject({ backend: 'vault', locked: false });
    expect(await exists(OS_FILE)).toBe(false);
    expect(await store.get('ssh:a:password')).toBe('moved-secret');

    const reopened = await open(os);
    expect(await reopened.unlock('master password')).toBe(true);
    expect(await reopened.get('ssh:a:password')).toBe('moved-secret');
  });

  it('finishes a move that a crash interrupted', async () => {
    const os = fakeOsEncryption();
    await (await open(os)).createVault('master password');
    // An OS file next to the vault, as left by a crash between the two writes.
    const first = await VaultSecretStore.open({
      folder: exportFolder,
      os,
      platform: 'darwin',
      kdf: TEST_KDF,
    });
    await first.set('left:behind', 'leftover');
    await writeFile(join(folder, OS_FILE), await readFile(join(exportFolder, OS_FILE)));

    const store = await open(os);
    await store.unlock('master password');
    expect(await store.get('left:behind')).toBe('leftover');
    expect(await exists(OS_FILE)).toBe(false);
  });

  it('refuses a second vault', async () => {
    const store = await open();
    await store.createVault('master password');
    await expect(store.createVault('another password')).rejects.toThrow('A vault already exists');
  });

  it('reports a wrong password and stays locked', async () => {
    await (await open()).createVault('master password');
    const store = await open();
    expect(await store.unlock('wrong password')).toBe(false);
    expect(store.status().locked).toBe(true);
  });

  it('reports a damaged vault on unlock', async () => {
    const store = await open();
    await store.createVault('master password');
    await store.set('k', 'v');
    const path = join(folder, VAULT_FILE);
    const file = JSON.parse(await readFile(path, 'utf8')) as { secrets: { data: string } };
    const bytes = Buffer.from(file.secrets.data, 'base64');
    bytes[0] = (bytes[0] ?? 0) ^ 1;
    file.secrets.data = bytes.toString('base64');
    await writeFile(path, JSON.stringify(file));
    await expect((await open()).unlock('master password')).rejects.toThrow(/damaged/);
  });

  it('locks, which makes secrets unreachable, and unlocks again', async () => {
    const store = await open();
    await store.createVault('master password');
    await store.set('k', 'v');
    await store.lock();
    expect(store.available()).toBe(false);
    await expect(store.get('k')).rejects.toThrow('The vault is locked');
    await expect(store.set('k', 'x')).rejects.toThrow('The vault is locked');
    await expect(store.unlock('master password')).resolves.toBe(true);
    expect(await store.get('k')).toBe('v');
  });

  it('changes the password', async () => {
    const store = await open();
    await store.createVault('master password');
    await store.set('k', 'v');
    expect(await store.changePassword('wrong password', 'new password')).toBe(false);
    expect(await store.changePassword('master password', 'new password')).toBe(true);
    expect(await store.get('k')).toBe('v');
    const reopened = await open();
    expect(await reopened.unlock('master password')).toBe(false);
    expect(await reopened.unlock('new password')).toBe(true);
    expect(await reopened.get('k')).toBe('v');
  });

  it('reports status changes', async () => {
    const seen: VaultStatus[] = [];
    const store = await open(fakeOsEncryption(), { onStatusChange: (s) => seen.push(s) });
    await store.createVault('master password');
    await store.lock();
    await store.unlock('master password');
    expect(seen.map((s) => s.locked)).toEqual([false, true, false]);
  });
});

describe('seal and unseal', () => {
  it('round-trips with the OS backend', async () => {
    const store = await open();
    const sealed = store.seal('scrollback with a secret');
    expect(Buffer.from(sealed).includes('scrollback')).toBe(false);
    expect(store.unseal(sealed)).toBe('scrollback with a secret');
  });

  it('round-trips with the vault backend', async () => {
    const store = await open();
    await store.createVault('master password');
    const sealed = store.seal('scrollback with a secret');
    expect(Buffer.from(sealed).includes('scrollback')).toBe(false);
    expect(store.unseal(sealed)).toBe('scrollback with a secret');
  });

  it('fails cleanly for data sealed by the other backend or another vault', async () => {
    const os = fakeOsEncryption();
    const osStore = await open(os);
    const byOs = osStore.seal('data');
    await osStore.createVault('master password');
    expect(() => osStore.unseal(byOs)).toThrow('The data was not sealed by this vault');
    const byVault = osStore.seal('data');

    await rm(join(folder, VAULT_FILE));
    const otherVault = await open(os);
    await otherVault.createVault('master password');
    expect(() => otherVault.unseal(byVault)).toThrow('The data was not sealed by this vault');

    const plainOs = await VaultSecretStore.open({ folder: exportFolder, os, platform: 'darwin' });
    expect(() => plainOs.unseal(byVault)).toThrow('The data was not sealed here');
  });

  it('refuses to seal while locked', async () => {
    const store = await open();
    await store.createVault('master password');
    await store.lock();
    expect(() => store.seal('data')).toThrow('The vault is locked');
  });
});

describe('export and import', () => {
  it('round-trips between stores and backends', async () => {
    const source = await open();
    await source.set('a', 'alpha');
    await source.set('b', 'beta');
    const path = join(exportFolder, 'out.kdsecrets');
    await source.exportTo(path, 'export passphrase');

    await rm(join(folder, OS_FILE));
    const target = await open();
    await target.createVault('master password');
    await target.set('b', 'old');
    await target.set('c', 'gamma');
    expect(await target.importFrom(path, 'export passphrase')).toEqual({ ok: true, imported: 2 });
    expect(await target.get('a')).toBe('alpha');
    expect(await target.get('b')).toBe('beta');
    expect(await target.get('c')).toBe('gamma');
  });

  it('reports a wrong passphrase and changes nothing', async () => {
    const store = await open();
    await store.set('a', 'alpha');
    const path = join(exportFolder, 'out.kdsecrets');
    await store.exportTo(path, 'export passphrase');
    await store.delete('a');
    expect(await store.importFrom(path, 'wrong passphrase')).toEqual({ ok: false, imported: 0 });
    expect(await store.get('a')).toBeNull();
  });

  it('refuses while locked', async () => {
    const store = await open();
    await store.createVault('master password');
    await store.lock();
    await expect(store.exportTo(join(exportFolder, 'x'), 'export passphrase')).rejects.toThrow(
      'The vault is locked',
    );
  });
});

describe('plain text never reaches the disk', () => {
  const secrets = ['Tr0ub4dor&3-first', 'correct-horse-battery-second', 'päss-third'];

  async function scan(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        await scan(path);
        continue;
      }
      const bytes = await readFile(path);
      for (const secret of secrets) {
        expect(bytes.includes(Buffer.from(secret, 'utf8')), `${secret} in ${path}`).toBe(false);
        expect(bytes.includes(Buffer.from(secret, 'utf8').toString('base64'))).toBe(false);
      }
    }
  }

  it('holds for the OS backend, the vault, sealed data and exports', async () => {
    const store = await open();
    for (const [i, secret] of secrets.entries()) await store.set(`ssh:${i}:password`, secret);
    await scan(folder);

    await writeFile(join(folder, 'scrollback.bin'), store.seal(secrets.join('\n')));
    await store.exportTo(join(folder, 'backup.kdsecrets'), 'export passphrase');
    await scan(folder);

    await store.createVault('master password');
    await writeFile(join(folder, 'scrollback-vault.bin'), store.seal(secrets.join('\n')));
    await store.set('extra', secrets[0] ?? '');
    await store.changePassword('master password', 'another password');
    await store.lock();
    await scan(folder);
  });
});
