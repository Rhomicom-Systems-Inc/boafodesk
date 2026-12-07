import { describe, expect, it } from 'vitest';
import { ImportFormatError, MAX_ENTRIES } from './common';
import { parseFileZilla } from './filezilla';
import { fixture } from './fixture';

function wrap(servers: string): string {
  return `<?xml version="1.0"?><FileZilla3><Servers>${servers}</Servers></FileZilla3>`;
}

describe('parseFileZilla', () => {
  const result = parseFileZilla(fixture('sitemanager.xml'));
  const byName = (name: string) => result.entries.find((entry) => entry.name === name);

  it('reads plain FTP with a base64 password', () => {
    expect(byName('Top level plain FTP')).toEqual({
      kind: 'ftp',
      name: 'Top level plain FTP',
      folder: '',
      host: 'ftp.example.com',
      port: 21,
      username: 'anonymous-ish',
      security: 'none',
      password: 'secret1',
    });
  });

  it('reads SFTP with a key file and a UTF-8 password inside a folder', () => {
    expect(byName('Deploy box')).toEqual({
      kind: 'ssh',
      name: 'Deploy box',
      folder: 'Production',
      host: 'sftp.example.com',
      port: 2222,
      username: 'deploy',
      password: 'pässwörd',
      identityFile: '/home/me/.ssh/id_ed25519',
    });
  });

  it('joins nested folders and keeps unicode names', () => {
    expect(byName('Kunde Übertragung 日本')).toMatchObject({
      kind: 'ftp',
      folder: 'Production/Customers',
      security: 'implicit',
      port: 990,
      password: 'kunde',
    });
  });

  it('maps explicit TLS and defaults the port', () => {
    expect(byName('Explicit with master password')).toMatchObject({
      security: 'explicit',
      port: 21,
    });
  });

  it('keeps a site whose password is protected and says so', () => {
    expect(byName('Explicit with master password')?.password).toBeUndefined();
    const note = result.skipped.find((s) => s.name === 'Explicit with master password');
    expect(note?.reason).toContain("protected by FileZilla's master password");
  });

  it('reads the encryption element on plain FTP sites', () => {
    expect(byName('Newer style encryption')).toMatchObject({
      security: 'implicit',
      port: 990,
      folder: 'Other',
    });
  });

  it('names a site after its host and treats logon type 0 as anonymous', () => {
    expect(byName('anon.example.org')).toMatchObject({ kind: 'ftp', security: 'none' });
    expect(byName('anon.example.org')?.username).toBeUndefined();
  });

  it('skips unsupported protocols and sites without a host', () => {
    expect(result.skipped).toContainEqual({ name: 'Bucket', reason: 'S3 is not supported.' });
    expect(result.skipped).toContainEqual({ name: 'No host', reason: 'The site has no host.' });
    expect(result.entries).toHaveLength(6);
  });

  it('skips an invalid port', () => {
    const out = parseFileZilla(
      wrap('<Server><Host>a</Host><Port>70000</Port><Protocol>0</Protocol><Name>x</Name></Server>'),
    );
    expect(out.entries).toEqual([]);
    expect(out.skipped).toEqual([{ name: 'x', reason: 'The port is not valid.' }]);
  });

  it('ignores unknown elements', () => {
    const out = parseFileZilla(
      wrap(
        '<Server><Host>a</Host><Protocol>1</Protocol><Bogus>1</Bogus><Name>x</Name></Server><Unknown/>',
      ),
    );
    expect(out.entries).toHaveLength(1);
  });

  it('reports malformed XML without file contents', () => {
    expect(() => parseFileZilla('<FileZilla3><Servers><Server>')).toThrow(ImportFormatError);
    expect(() => parseFileZilla('<FileZilla3><Servers><Server>')).toThrow(/not valid XML/);
  });

  it('rejects a file that is not a FileZilla file', () => {
    expect(() => parseFileZilla('<other/>')).toThrow(/not a FileZilla/);
  });

  it('refuses a DOCTYPE, so no entity or external file is ever read', () => {
    const hostile =
      '<?xml version="1.0"?><!DOCTYPE FileZilla3 [<!ENTITY x SYSTEM "file:///etc/passwd">]>' +
      '<FileZilla3><Servers><Server><Host>&x;</Host></Server></Servers></FileZilla3>';
    expect(() => parseFileZilla(hostile)).toThrow(/DOCTYPE/);
  });

  it('refuses input over 10 MB', () => {
    expect(() => parseFileZilla('a'.repeat(10 * 1024 * 1024 + 1))).toThrow(/10 MB/);
  });

  it('stops at the entry cap and says so', () => {
    const server = '<Server><Host>h</Host><Protocol>1</Protocol><Name>n</Name></Server>';
    const out = parseFileZilla(wrap(server.repeat(MAX_ENTRIES + 5)));
    expect(out.entries).toHaveLength(MAX_ENTRIES);
    expect(out.skipped).toHaveLength(1);
    expect(out.skipped[0]?.reason).toContain('more than');
  });

  it('survives deeply nested folders', () => {
    const depth = 500;
    const nested =
      '<Folder>x'.repeat(depth) +
      '<Server><Host>h</Host><Protocol>1</Protocol></Server>' +
      '</Folder>'.repeat(depth);
    const out = parseFileZilla(wrap(nested));
    expect(out.entries).toEqual([]);
    expect(out.skipped[0]?.reason).toContain('nested too deeply');
  });
});
