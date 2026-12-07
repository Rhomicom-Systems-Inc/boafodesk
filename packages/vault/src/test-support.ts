import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { KdfParams } from './crypto';
import type { OsEncryption } from './store';

/** Cheap scrypt settings so tests run fast. Never used outside tests. */
export const TEST_KDF: KdfParams = { N: 2 ** 10, r: 8, p: 1 };

/**
 * A stand-in for safeStorage that really encrypts, with a key of its own, so
 * a test can check that no plain text reaches the disk.
 */
export function fakeOsEncryption(
  overrides: { available?: boolean; linuxBackend?: string } = {},
): OsEncryption {
  const key = randomBytes(32);
  return {
    isEncryptionAvailable: () => overrides.available ?? true,
    getSelectedStorageBackend: () => overrides.linuxBackend ?? 'gnome_libsecret',
    encryptString(plainText) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const data = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), data]);
    },
    decryptString(encrypted) {
      const decipher = createDecipheriv('aes-256-gcm', key, encrypted.subarray(0, 12));
      decipher.setAuthTag(encrypted.subarray(12, 28));
      return Buffer.concat([decipher.update(encrypted.subarray(28)), decipher.final()]).toString(
        'utf8',
      );
    },
  };
}
