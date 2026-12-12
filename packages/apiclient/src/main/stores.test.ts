import { readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { API_CERT_FAILURES_MAX } from '@boafodesk/contracts';
import { describe, expect, it } from 'vitest';
import { CertTrust, VERIFY_ACCEPT, VERIFY_DEFAULT, type VerifyRequest } from './certs';
import { History } from './history';
import { ApiSecrets, lookupPrefixes, scratchPrefix, storagePrefix } from './secrets';
import { readSpecFile } from './spec-file';
import { Spool } from './spool';
import { FakeVault, tempDir, template } from './test-support';

const failing = (hostname: string, fingerprint = 'sha256/AAA'): VerifyRequest => ({
  hostname,
  errorCode: -202,
  certificate: {
    fingerprint,
    subjectName: 'CN=self',
    issuerName: 'CN=self',
    validStart: 1_700_000_000,
    validExpiry: 1_800_000_000,
  },
});

describe('CertTrust', () => {
  it('leaves Chromium to decide by default and never accepts an untrusted failure', async () => {
    const certs = new CertTrust(join(await tempDir(), 'trusted.json'));
    expect(certs.verify({ ...failing('a.test'), errorCode: 0 })).toBe(VERIFY_DEFAULT);
    expect(certs.verify(failing('a.test'))).toBe(VERIFY_DEFAULT);
    expect(certs.failure('A.TEST')).toMatchObject({
      subject: 'CN=self',
      fingerprint256: 'sha256/AAA',
    });
  });

  it('accepts only the trusted host and fingerprint pair and persists it', async () => {
    const file = join(await tempDir(), 'trusted.json');
    const certs = new CertTrust(file);
    expect(await certs.trust('a.test')).toBe(false);
    certs.verify(failing('a.test'));
    expect(await certs.trust('a.test')).toBe(true);
    expect(certs.verify(failing('a.test'))).toBe(VERIFY_ACCEPT);
    expect(certs.verify(failing('a.test', 'sha256/BBB'))).toBe(VERIFY_DEFAULT);
    expect(certs.verify(failing('b.test'))).toBe(VERIFY_DEFAULT);
    expect((await stat(file)).mode & 0o777).toBe(0o600);

    const again = new CertTrust(file);
    expect(again.verify(failing('a.test'))).toBe(VERIFY_ACCEPT);
    await again.untrust('a.test');
    expect(again.verify(failing('a.test'))).toBe(VERIFY_DEFAULT);
    expect(new CertTrust(file).list()).toEqual([]);
  });

  it('keeps a bounded number of failures', async () => {
    const certs = new CertTrust(join(await tempDir(), 'trusted.json'));
    for (let i = 0; i <= API_CERT_FAILURES_MAX; i += 1) certs.verify(failing(`h${i}.test`));
    expect(certs.failure('h0.test')).toBeNull();
    expect(certs.failure(`h${API_CERT_FAILURES_MAX}.test`)).not.toBeNull();
  });

  it('trusts nothing when the file is damaged', async () => {
    const file = join(await tempDir(), 'trusted.json');
    await writeFile(file, '{"version":1,"trusted":"x"}');
    const certs = new CertTrust(file);
    expect(certs.verify(failing('a.test'))).toBe(VERIFY_DEFAULT);
  });
});

describe('ApiSecrets', () => {
  const scope = { kind: 'collection', collectionId: 'c1', environmentId: 'e1' } as const;

  it('uses the decided vault key layout', () => {
    expect(storagePrefix(scope)).toBe('api:c1:env:e1:');
    expect(storagePrefix({ ...scope, environmentId: null })).toBe('api:c1:collection:');
    expect(storagePrefix({ kind: 'scratch', tabId: 'tab:1' })).toBe('api:scratch:tab%3A1:');
    expect(lookupPrefixes(scope)).toEqual(['api:c1:env:e1:', 'api:c1:collection:']);
  });

  it('stores values with no origins and lists names only', async () => {
    const vault = new FakeVault();
    const dir = await tempDir();
    const secrets = new ApiSecrets(() => vault, join(dir, 'names.json'));
    await secrets.set(scope, 'token', 'value-1');
    expect(vault.values.get('api:c1:env:e1:token')).toBe('{"value":"value-1","origins":[]}');
    await secrets.addOrigin('api:c1:env:e1:token', 'https://a.test');
    await secrets.addOrigin('api:c1:env:e1:token', 'https://a.test');
    expect(await secrets.list(scope)).toEqual([{ name: 'token', origins: ['https://a.test'] }]);
    expect(JSON.stringify(await secrets.list(scope))).not.toContain('value-1');

    // Setting again resets the origins.
    await secrets.set(scope, 'token', 'value-2');
    expect(vault.origins('api:c1:env:e1:token')).toEqual([]);

    vault.locked = true;
    expect(await secrets.list(scope)).toEqual([{ name: 'token', origins: [] }]);
    await expect(secrets.set(scope, 'x', 'y')).rejects.toThrow('locked');
    expect(await secrets.read('api:c1:env:e1:token')).toEqual({ ok: false, vaultLocked: true });
    vault.locked = false;

    const index = JSON.parse(await readFile(join(dir, 'names.json'), 'utf8')) as unknown;
    expect(index).toEqual({ version: 1, scopes: { 'api:c1:env:e1:': ['token'] } });
    await secrets.delete(scope, 'token');
    expect(await secrets.list(scope)).toEqual([]);
  });

  it('deletes a whole prefix from the vault and the index', async () => {
    const vault = new FakeVault();
    const secrets = new ApiSecrets(() => vault, join(await tempDir(), 'names.json'));
    const tab = { kind: 'scratch', tabId: 't1' } as const;
    await secrets.set(tab, 'a', '1');
    await secrets.set(scope, 'b', '2');
    await secrets.deletePrefix(scratchPrefix('t1'));
    expect([...vault.values.keys()]).toEqual(['api:c1:env:e1:b']);
    expect(await secrets.list(tab)).toEqual([]);
  });
});

describe('Spool', () => {
  it('sweeps leftovers, keeps the folder private and deletes files on release', async () => {
    const dir = join(await tempDir(), 'spool');
    const spool = new Spool(dir);
    await spool.sweep();
    expect((await stat(dir)).mode & 0o777).toBe(0o700);
    await writeFile(join(dir, 'leftover'), 'x');
    await spool.sweep();
    expect(await readdir(dir)).toEqual([]);

    const a = spool.allocate('t1');
    const b = spool.allocate('t2');
    expect(a.path.startsWith(dir)).toBe(true);
    expect(a.path).not.toBe(b.path);
    await writeFile(a.path, 'body-a');
    await writeFile(b.path, 'body-b');

    const out = join(await tempDir(), 'saved.bin');
    await spool.saveAs(a.spoolId, out);
    expect(await readFile(out, 'utf8')).toBe('body-a');

    await spool.releaseTab('t1');
    expect(spool.path(a.spoolId)).toBeNull();
    expect(await readdir(dir)).toEqual([b.path.slice(dir.length + 1)]);
    await spool.releaseAll();
    expect(await readdir(dir)).toEqual([]);
    await expect(spool.saveAs(b.spoolId, out)).rejects.toThrow();
  });
});

describe('History', () => {
  it('keeps masked templates and clears them', () => {
    const history = new History();
    history.add({
      id: 'h1',
      sentAt: 1,
      collectionName: null,
      errorCode: null,
      timeMs: 5,
      template: template({
        headers: [
          {
            name: 'Authorization',
            value: 'Bearer abcdefghijklmnopqrstuvwxyz123456',
            enabled: true,
          },
        ],
      }),
      status: 200,
    });
    expect(JSON.stringify(history.list())).not.toContain('abcdefghijklmnopqrstuvwxyz123456');
    history.clear();
    expect(history.list()).toEqual([]);
  });
});

describe('readSpecFile', () => {
  it('reads up to the cap and fails past it', async () => {
    const dir = await tempDir();
    const file = join(dir, 'spec.yaml');
    await writeFile(file, 'openapi: 3.0.0');
    expect(await readSpecFile(file, 14)).toEqual({ ok: true, text: 'openapi: 3.0.0' });
    expect(await readSpecFile(file, 13)).toEqual({
      ok: false,
      error: { code: 'spec-too-large', what: 'document', limit: 13 },
    });
    expect(await readSpecFile(dir, 100)).toMatchObject({
      ok: false,
      error: { code: 'parse-error', message: 'Not a file.' },
    });
    expect(await readSpecFile(join(dir, 'none.yaml'), 100)).toMatchObject({
      ok: false,
      error: { code: 'parse-error' },
    });
  });
});
