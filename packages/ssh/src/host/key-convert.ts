import { createPrivateKey, randomBytes, type KeyObject } from 'node:crypto';

/**
 * ssh2 cannot read PKCS#8 private keys ("BEGIN PRIVATE KEY", as openssl and
 * many cloud consoles write them). This turns one into a format it reads:
 * PKCS#1 for RSA, SEC1 for EC and an unencrypted OpenSSH key for Ed25519.
 * The result stays in memory and is never written to disk.
 */

const PKCS8 = /-----BEGIN PRIVATE KEY-----/;
const ENCRYPTED_PKCS8 = /-----BEGIN ENCRYPTED PRIVATE KEY-----/;

export function isPkcs8(data: Buffer): boolean {
  const text = data.toString('latin1');
  return PKCS8.test(text) || ENCRYPTED_PKCS8.test(text);
}

export function isEncryptedPkcs8(data: Buffer): boolean {
  return ENCRYPTED_PKCS8.test(data.toString('latin1'));
}

/**
 * True for a PuTTY key ssh2 cannot read: version 3 (PuTTYgen's default since
 * 0.75), or a version 2 key that is not RSA or DSA.
 */
export function isUnsupportedPpk(data: Buffer): boolean {
  const first = data.toString('latin1', 0, 64).split(/\r?\n/, 1)[0] ?? '';
  const match = /^PuTTY-User-Key-File-(\d+):\s*(\S+)/.exec(first);
  if (!match) return false;
  return match[1] !== '2' || !['ssh-rsa', 'ssh-dss'].includes(match[2] ?? '');
}

/** The passphrase of an encrypted PKCS#8 key was missing or wrong. */
export class Pkcs8PassphraseError extends Error {
  constructor() {
    super('Wrong or missing passphrase');
  }
}

/**
 * Converts a PKCS#8 key to a format ssh2 reads. Throws Pkcs8PassphraseError
 * when an encrypted key gets no passphrase or a wrong one, and an Error with
 * a short message for a key it cannot convert.
 */
export function convertPkcs8(data: Buffer, passphrase?: string): Buffer {
  const encrypted = isEncryptedPkcs8(data);
  if (encrypted && passphrase === undefined) throw new Pkcs8PassphraseError();
  let key: KeyObject;
  try {
    key = createPrivateKey({
      key: data,
      format: 'pem',
      ...(encrypted ? { passphrase } : {}),
    });
  } catch (error) {
    // OpenSSL and BoringSSL (in Electron) word and code these errors
    // differently, so any failure on an encrypted key counts as a wrong
    // passphrase.
    if (encrypted) throw new Pkcs8PassphraseError();
    throw new Error('Unreadable PKCS#8 key', { cause: error });
  }
  switch (key.asymmetricKeyType) {
    case 'rsa':
      return Buffer.from(key.export({ type: 'pkcs1', format: 'pem' }));
    case 'ec':
      return Buffer.from(key.export({ type: 'sec1', format: 'pem' }));
    case 'ed25519': {
      const jwk = key.export({ format: 'jwk' });
      if (!jwk.d || !jwk.x) throw new Error('Unreadable Ed25519 key');
      return openSshEd25519(Buffer.from(jwk.d, 'base64url'), Buffer.from(jwk.x, 'base64url'));
    }
    default:
      throw new Error(`Unsupported key type ${key.asymmetricKeyType ?? 'unknown'}`);
  }
}

function sshString(value: Buffer | string): Buffer {
  const bytes = typeof value === 'string' ? Buffer.from(value) : value;
  const length = Buffer.alloc(4);
  length.writeUInt32BE(bytes.length);
  return Buffer.concat([length, bytes]);
}

function uint32(value: number): Buffer {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32BE(value);
  return bytes;
}

/**
 * An unencrypted OpenSSH private key ("BEGIN OPENSSH PRIVATE KEY") for an
 * Ed25519 seed and public key, laid out as in OpenSSH's PROTOCOL.key.
 * `check` is the random number OpenSSH repeats twice in the private part.
 */
export function openSshEd25519(
  seed: Buffer,
  publicKey: Buffer,
  comment = '',
  check = randomBytes(4).readUInt32BE(),
): Buffer {
  if (seed.length !== 32 || publicKey.length !== 32) throw new Error('Unreadable Ed25519 key');
  const type = 'ssh-ed25519';
  const publicBlob = Buffer.concat([sshString(type), sshString(publicKey)]);
  const unpadded = Buffer.concat([
    uint32(check),
    uint32(check),
    sshString(type),
    sshString(publicKey),
    sshString(Buffer.concat([seed, publicKey])),
    sshString(comment),
  ]);
  const padding = Buffer.from(
    Array.from({ length: (8 - (unpadded.length % 8)) % 8 }, (_, i) => i + 1),
  );
  const body = Buffer.concat([
    Buffer.from('openssh-key-v1\0'),
    sshString('none'),
    sshString('none'),
    sshString(''),
    uint32(1),
    sshString(publicBlob),
    sshString(Buffer.concat([unpadded, padding])),
  ]);
  const lines = body.toString('base64').match(/.{1,70}/g) ?? [];
  return Buffer.from(
    ['-----BEGIN OPENSSH PRIVATE KEY-----', ...lines, '-----END OPENSSH PRIVATE KEY-----', ''].join(
      '\n',
    ),
  );
}
