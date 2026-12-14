import { generateKeyPairSync, sign, verify } from 'node:crypto';
import { utils } from 'ssh2';
import { describe, expect, it } from 'vitest';
import {
  convertPkcs8,
  isEncryptedPkcs8,
  isPkcs8,
  isUnsupportedPpk,
  openSshEd25519,
  Pkcs8PassphraseError,
} from './key-convert';

function parsed(data: Buffer) {
  const key = utils.parseKey(data);
  if (key instanceof Error) throw key;
  if (Array.isArray(key)) throw new Error('Expected one key');
  return key;
}

describe('openSshEd25519', () => {
  it('writes a key ssh2 reads, with the same public key and working signatures', () => {
    const pair = generateKeyPairSync('ed25519');
    const jwk = pair.privateKey.export({ format: 'jwk' });
    const seed = Buffer.from(jwk.d ?? '', 'base64url');
    const pub = Buffer.from(jwk.x ?? '', 'base64url');
    const key = parsed(openSshEd25519(seed, pub, 'test', 7));

    expect(key.type).toBe('ssh-ed25519');
    expect(key.getPublicSSH().subarray(-32)).toEqual(pub);
    const data = Buffer.from('payload');
    const signature = key.sign(data);
    expect(signature).toEqual(sign(null, data, pair.privateKey));
    expect(verify(null, data, pair.publicKey, signature)).toBe(true);
    expect(key.verify(data, signature)).toBe(true);
  });

  it('wraps base64 at 70 characters like ssh-keygen', () => {
    const text = openSshEd25519(Buffer.alloc(32, 1), Buffer.alloc(32, 2)).toString();
    const lines = text.trim().split('\n').slice(1, -1);
    expect(lines.every((line) => line.length <= 70)).toBe(true);
    expect(lines[0]).toHaveLength(70);
  });

  it('rejects seeds and public keys of the wrong length', () => {
    expect(() => openSshEd25519(Buffer.alloc(31), Buffer.alloc(32))).toThrow(
      'Unreadable Ed25519 key',
    );
  });
});

describe('convertPkcs8', () => {
  const rsa = (passphrase?: string) =>
    Buffer.from(
      generateKeyPairSync('rsa', {
        modulusLength: 2048,
        privateKeyEncoding: {
          type: 'pkcs8',
          format: 'pem',
          ...(passphrase !== undefined ? { cipher: 'aes-256-cbc', passphrase } : {}),
        },
        publicKeyEncoding: { type: 'spki', format: 'pem' },
      }).privateKey,
    );

  it('detects plain and encrypted PKCS#8 keys', () => {
    const plain = rsa();
    const encrypted = rsa('pw');
    expect([isPkcs8(plain), isEncryptedPkcs8(plain)]).toEqual([true, false]);
    expect([isPkcs8(encrypted), isEncryptedPkcs8(encrypted)]).toEqual([true, true]);
    expect(isPkcs8(Buffer.from('-----BEGIN OPENSSH PRIVATE KEY-----'))).toBe(false);
  });

  it('turns an RSA key into PKCS#1', () => {
    expect(convertPkcs8(rsa()).toString()).toContain('BEGIN RSA PRIVATE KEY');
  });

  it('throws Pkcs8PassphraseError for a missing or wrong passphrase', () => {
    const encrypted = rsa('pw');
    expect(() => convertPkcs8(encrypted)).toThrow(Pkcs8PassphraseError);
    expect(() => convertPkcs8(encrypted, 'nope')).toThrow(Pkcs8PassphraseError);
    expect(convertPkcs8(encrypted, 'pw').toString()).toContain('BEGIN RSA PRIVATE KEY');
  });

  it('names key types it cannot convert', () => {
    const x25519 = Buffer.from(
      generateKeyPairSync('x25519', {
        privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
        publicKeyEncoding: { type: 'spki', format: 'pem' },
      }).privateKey,
    );
    expect(() => convertPkcs8(x25519)).toThrow('Unsupported key type x25519');
  });

  it('reports a damaged key as unreadable', () => {
    const damaged = Buffer.from('-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n');
    expect(() => convertPkcs8(damaged)).toThrow('Unreadable PKCS#8 key');
  });
});

describe('isUnsupportedPpk', () => {
  const ppk = (header: string) => Buffer.from(`${header}\r\nEncryption: none\r\n`);

  it('accepts version 2 RSA and DSA keys, which ssh2 reads', () => {
    expect(isUnsupportedPpk(ppk('PuTTY-User-Key-File-2: ssh-rsa'))).toBe(false);
    expect(isUnsupportedPpk(ppk('PuTTY-User-Key-File-2: ssh-dss'))).toBe(false);
  });

  it('flags version 3 keys and version 2 keys of other types', () => {
    expect(isUnsupportedPpk(ppk('PuTTY-User-Key-File-3: ssh-rsa'))).toBe(true);
    expect(isUnsupportedPpk(ppk('PuTTY-User-Key-File-2: ssh-ed25519'))).toBe(true);
  });

  it('ignores files that are not PuTTY keys', () => {
    expect(isUnsupportedPpk(Buffer.from('-----BEGIN OPENSSH PRIVATE KEY-----\n'))).toBe(false);
  });
});
