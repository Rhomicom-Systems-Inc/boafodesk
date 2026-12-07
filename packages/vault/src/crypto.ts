import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'node:crypto';
import { z } from 'zod';

/**
 * The building blocks every encrypted vault file uses: a key derived from a
 * password with scrypt, and AES-256-GCM with a fresh random IV per message.
 * GCM's authentication tag makes a wrong key and a changed byte fail the
 * same way: decryption returns null and nothing is revealed.
 */

export const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const SALT_BYTES = 16;

/** scrypt cost parameters. N must be a power of two. */
export interface KdfParams {
  readonly N: number;
  readonly r: number;
  readonly p: number;
}

/**
 * About 128 MiB of memory and a few hundred milliseconds per derivation on a
 * current laptop. That makes each password guess expensive.
 */
export const DEFAULT_KDF: KdfParams = { N: 2 ** 17, r: 8, p: 1 };

const base64 = z
  .string()
  .max(64 * 1024 * 1024)
  .regex(/^[A-Za-z0-9+/]*={0,2}$/);

/**
 * The bounds a stored file may ask for. The upper bounds stop a crafted file
 * from making the app allocate gigabytes; the lower bound keeps tests fast
 * while still refusing trivial costs.
 */
export const kdfSchema = z.object({
  name: z.literal('scrypt'),
  N: z
    .number()
    .int()
    .min(2 ** 10)
    .max(2 ** 20)
    .refine((n) => (n & (n - 1)) === 0, 'N must be a power of two'),
  r: z.number().int().min(1).max(32),
  p: z.number().int().min(1).max(16),
  salt: base64,
});
export type StoredKdf = z.infer<typeof kdfSchema>;

export const sealedSchema = z.object({ iv: base64, tag: base64, data: base64 });
export type StoredSealed = z.infer<typeof sealedSchema>;

export interface Sealed {
  readonly iv: Buffer;
  readonly tag: Buffer;
  readonly data: Buffer;
}

export function newKdf(params: KdfParams): StoredKdf {
  return { name: 'scrypt', ...params, salt: randomBytes(SALT_BYTES).toString('base64') };
}

/** Derives a 256-bit key. The password is normalized so the same characters give the same key on every system. */
export function deriveKey(password: string, kdf: StoredKdf): Promise<Buffer> {
  const secret = Buffer.from(password.normalize('NFC'), 'utf8');
  const salt = Buffer.from(kdf.salt, 'base64');
  // scrypt needs 128 * N * r bytes; Node refuses anything above maxmem.
  const maxmem = 2 * 128 * kdf.N * kdf.r;
  return new Promise((resolve, reject) => {
    scrypt(secret, salt, KEY_BYTES, { N: kdf.N, r: kdf.r, p: kdf.p, maxmem }, (error, key) => {
      secret.fill(0);
      if (error) reject(error);
      else resolve(key);
    });
  });
}

export function encrypt(key: Buffer, plaintext: Buffer, aad: Buffer): Sealed {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const data = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { iv, tag: cipher.getAuthTag(), data };
}

/** Returns null if the key is wrong or any byte of the message or `aad` changed. */
export function decrypt(key: Buffer, sealed: Sealed, aad: Buffer): Buffer | null {
  if (sealed.iv.length !== IV_BYTES || sealed.tag.length !== TAG_BYTES) return null;
  const decipher = createDecipheriv('aes-256-gcm', key, sealed.iv);
  decipher.setAAD(aad);
  decipher.setAuthTag(sealed.tag);
  const head = decipher.update(sealed.data);
  try {
    return Buffer.concat([head, decipher.final()]);
  } catch {
    // final() throws only when the tag does not match. The partial output is
    // unauthenticated and is wiped.
    head.fill(0);
    return null;
  }
}

export function toStored(sealed: Sealed): StoredSealed {
  return {
    iv: sealed.iv.toString('base64'),
    tag: sealed.tag.toString('base64'),
    data: sealed.data.toString('base64'),
  };
}

export function fromStored(stored: StoredSealed): Sealed {
  return {
    iv: Buffer.from(stored.iv, 'base64'),
    tag: Buffer.from(stored.tag, 'base64'),
    data: Buffer.from(stored.data, 'base64'),
  };
}

/** Binds the format name and the KDF settings to a message, so editing them breaks decryption. */
export function headerAad(format: string, part: string, kdf: StoredKdf): Buffer {
  return Buffer.from(
    JSON.stringify([format, part, kdf.name, kdf.N, kdf.r, kdf.p, kdf.salt]),
    'utf8',
  );
}

/** Seal layout for raw bytes: IV, tag, then ciphertext. */
export function packSealed(sealed: Sealed): Buffer {
  return Buffer.concat([sealed.iv, sealed.tag, sealed.data]);
}

export function unpackSealed(bytes: Uint8Array): Sealed | null {
  if (bytes.length < IV_BYTES + TAG_BYTES) return null;
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    iv: buffer.subarray(0, IV_BYTES),
    tag: buffer.subarray(IV_BYTES, IV_BYTES + TAG_BYTES),
    data: buffer.subarray(IV_BYTES + TAG_BYTES),
  };
}
