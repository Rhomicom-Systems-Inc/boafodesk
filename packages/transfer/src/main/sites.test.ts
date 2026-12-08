import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { TransferSite } from '@boafodesk/contracts';
import type { PeerCertificate } from '../engine/protocol';
import { certificateProblems, decideCertificate, serverKey } from './certificates';
import { Harness } from './test-support';
import { CERTIFICATES_FILE, SITES_FILE } from './transfer-main';

const site = (id: string, extra: Partial<TransferSite> = {}): TransferSite => ({
  id,
  name: `Site ${id}`,
  folder: '',
  host: 'ftp.example.com',
  security: 'explicit',
  username: 'alice',
  hasPassword: false,
  ...extra,
});

let harness: Harness;
afterEach(async () => {
  await harness?.dispose();
});

describe('FTP site store', () => {
  it('saves a site with its password in the SecretStore only', async () => {
    harness = new Harness();
    const saved = await harness.invoke('transfer:sites:save', {
      site: site('s1', { hasPassword: false }),
      password: 'hunter2',
    });
    expect(saved.hasPassword).toBe(true);
    expect(harness.secrets.values.get('transfer:s1:password')).toBe('hunter2');
    const text = readFileSync(join(harness.userData, SITES_FILE), 'utf8');
    expect(text).not.toContain('hunter2');
    expect(await harness.invoke('transfer:sites:list', undefined)).toHaveLength(1);
    expect(harness.eventsOn('transfer:sitesChanged')).toHaveLength(1);
  });

  it('ignores hasPassword from the request and keeps the password when absent', async () => {
    harness = new Harness();
    await harness.invoke('transfer:sites:save', { site: site('s1'), password: 'pw' });
    const renamed = await harness.invoke('transfer:sites:save', {
      site: site('s1', { name: 'Renamed', hasPassword: false }),
    });
    expect(renamed.hasPassword).toBe(true);
    expect(renamed.name).toBe('Renamed');
    const cleared = await harness.invoke('transfer:sites:save', {
      site: site('s1', { hasPassword: true }),
      password: null,
    });
    expect(cleared.hasPassword).toBe(false);
    expect(harness.secrets.values.has('transfer:s1:password')).toBe(false);
  });

  it('refuses to save a password while the vault is locked', async () => {
    harness = new Harness();
    harness.secrets.unlocked = false;
    await expect(
      harness.invoke('transfer:sites:save', { site: site('s1'), password: 'pw' }),
    ).rejects.toThrow(/vault is locked/);
    expect(await harness.invoke('transfer:sites:list', undefined)).toEqual([]);
  });

  it('deletes a site with its password, and refuses while the vault is locked', async () => {
    harness = new Harness();
    await harness.invoke('transfer:sites:save', { site: site('s1'), password: 'pw' });
    harness.secrets.unlocked = false;
    await expect(harness.invoke('transfer:sites:delete', { id: 's1' })).rejects.toThrow(/Unlock/);
    harness.secrets.unlocked = true;
    await harness.invoke('transfer:sites:delete', { id: 's1' });
    expect(harness.secrets.values.size).toBe(0);
    expect(await harness.invoke('transfer:sites:list', undefined)).toEqual([]);
  });

  it('never overwrites a damaged sites file', async () => {
    harness = new Harness();
    mkdirSync(harness.userData, { recursive: true });
    const file = join(harness.userData, SITES_FILE);
    writeFileSync(file, '{ not json');
    await expect(harness.invoke('transfer:sites:list', undefined)).rejects.toThrow(/damaged/);
    await expect(harness.invoke('transfer:sites:save', { site: site('s1') })).rejects.toThrow();
    expect(readFileSync(file, 'utf8')).toBe('{ not json');
  });

  it('refuses a sites file of another version', async () => {
    harness = new Harness();
    mkdirSync(harness.userData, { recursive: true });
    writeFileSync(join(harness.userData, SITES_FILE), JSON.stringify({ version: 9, sites: [] }));
    await expect(harness.invoke('transfer:sites:list', undefined)).rejects.toThrow(/version/);
  });

  it('provides transferSites for importers', async () => {
    harness = new Harness();
    const writer = harness.siteWriter;
    expect(await writer.add(site('s1'), { password: 'pw' })).toEqual({ secretsSaved: 1 });
    harness.secrets.unlocked = false;
    expect(await writer.add(site('s2'), { password: 'pw' })).toEqual({ secretsSaved: 0 });
    await expect(writer.add(site('s1'), {})).rejects.toThrow(/exists/);
    const listed = await writer.list();
    expect(listed.map((entry) => [entry.id, entry.hasPassword])).toEqual([
      ['s1', true],
      ['s2', false],
    ]);
    expect(harness.eventsOn('transfer:sitesChanged')).toHaveLength(2);
  });
});

const certificate = (extra: Partial<PeerCertificate> = {}): PeerCertificate => ({
  fingerprint: 'AA:BB',
  subject: 'CN=ftp.example.com',
  issuer: 'CN=ftp.example.com',
  validFrom: 'Jan 1 00:00:00 2026 GMT',
  validTo: 'Jan 1 00:00:00 2027 GMT',
  authorizationError: 'DEPTH_ZERO_SELF_SIGNED_CERT',
  hostnameError: null,
  ...extra,
});

describe('certificate decisions', () => {
  it('maps engine errors to problems', () => {
    expect(certificateProblems(certificate({ authorizationError: 'CERT_HAS_EXPIRED' }))).toEqual([
      'expired',
    ]);
    expect(certificateProblems(certificate({ authorizationError: 'CERT_NOT_YET_VALID' }))).toEqual([
      'not-yet-valid',
    ]);
    expect(
      certificateProblems(certificate({ authorizationError: 'SELF_SIGNED', hostnameError: 'x' })),
    ).toEqual(['untrusted', 'hostname-mismatch']);
    expect(certificateProblems(certificate({ authorizationError: null }))).toEqual([]);
  });

  it('accepts a clean certificate or a trusted fingerprint silently', () => {
    expect(decideCertificate('h:21', certificate({ authorizationError: null }), []).kind).toBe(
      'accept',
    );
    expect(decideCertificate('h:21', certificate(), ['aa:bb']).kind).toBe('accept');
  });

  it('asks for an untrusted certificate, and says when it changed', () => {
    const fresh = decideCertificate('h:21', certificate(), []);
    expect(fresh).toMatchObject({
      kind: 'ask',
      info: { problems: ['untrusted'], knownFingerprint: null },
    });
    const changed = decideCertificate('h:21', certificate(), ['CC:DD']);
    expect(changed).toMatchObject({
      kind: 'ask',
      info: { problems: ['untrusted', 'changed'], knownFingerprint: 'CC:DD', server: 'h:21' },
    });
  });

  it('keys servers by lower-case host and port', () => {
    expect(serverKey('FTP.Example.com', 990)).toBe('ftp.example.com:990');
    expect(serverKey('::1', 21)).toBe('[::1]:21');
  });

  it('forgets accepted certificates per server', async () => {
    harness = new Harness();
    mkdirSync(harness.userData, { recursive: true });
    writeFileSync(
      join(harness.userData, CERTIFICATES_FILE),
      JSON.stringify({ version: 1, servers: { 'ftp.example.com:21': ['AA:BB'] } }),
    );
    expect(
      await harness.invoke('ftp:certificates:forget', { host: 'ftp.example.com', port: 21 }),
    ).toEqual({ removed: 1 });
    expect(
      await harness.invoke('ftp:certificates:forget', { host: 'ftp.example.com', port: 21 }),
    ).toEqual({ removed: 0 });
  });
});
