import { describe, expect, it } from 'vitest';
import {
  DEFAULT_KDF,
  decrypt,
  deriveKey,
  encrypt,
  headerAad,
  kdfSchema,
  newKdf,
  packSealed,
  unpackSealed,
} from './crypto';
import { TEST_KDF } from './test-support';

const aad = Buffer.from('test');

describe('deriveKey', () => {
  it('gives the same key for the same password and salt, with the default cost', async () => {
    const kdf = newKdf(DEFAULT_KDF);
    const a = await deriveKey('correct horse', kdf);
    const b = await deriveKey('correct horse', kdf);
    expect(a.length).toBe(32);
    expect(a.equals(b)).toBe(true);
  });

  it('gives different keys for different salts or passwords', async () => {
    const kdf = newKdf(TEST_KDF);
    const a = await deriveKey('password one', kdf);
    expect(a.equals(await deriveKey('password two', kdf))).toBe(false);
    expect(a.equals(await deriveKey('password one', newKdf(TEST_KDF)))).toBe(false);
  });

  it('treats composed and decomposed accents as the same password', async () => {
    const kdf = newKdf(TEST_KDF);
    const composed = await deriveKey('café', kdf);
    const decomposed = await deriveKey('café', kdf);
    expect(composed.equals(decomposed)).toBe(true);
  });
});

describe('kdfSchema', () => {
  it('refuses costs that are too high or not a power of two', () => {
    const base = newKdf(TEST_KDF);
    expect(kdfSchema.safeParse({ ...base, N: 2 ** 24 }).success).toBe(false);
    expect(kdfSchema.safeParse({ ...base, N: 3000 }).success).toBe(false);
    expect(kdfSchema.safeParse({ ...base, r: 1000 }).success).toBe(false);
    expect(kdfSchema.safeParse(base).success).toBe(true);
  });
});

describe('encrypt and decrypt', () => {
  it('round-trips with a fresh IV each time', async () => {
    const key = await deriveKey('pw', newKdf(TEST_KDF));
    const first = encrypt(key, Buffer.from('hello'), aad);
    const second = encrypt(key, Buffer.from('hello'), aad);
    expect(first.iv.equals(second.iv)).toBe(false);
    expect(decrypt(key, first, aad)?.toString()).toBe('hello');
  });

  it('returns null for a wrong key', async () => {
    const kdf = newKdf(TEST_KDF);
    const sealed = encrypt(await deriveKey('right', kdf), Buffer.from('hello'), aad);
    expect(decrypt(await deriveKey('wrong', kdf), sealed, aad)).toBeNull();
  });

  it('returns null when a byte of the ciphertext, tag or additional data changes', async () => {
    const key = await deriveKey('pw', newKdf(TEST_KDF));
    const sealed = encrypt(key, Buffer.from('hello world'), aad);
    const flipped = Buffer.from(sealed.data);
    flipped[0] = (flipped[0] ?? 0) ^ 1;
    expect(decrypt(key, { ...sealed, data: flipped }, aad)).toBeNull();
    const tag = Buffer.from(sealed.tag);
    tag[3] = (tag[3] ?? 0) ^ 0x80;
    expect(decrypt(key, { ...sealed, tag }, aad)).toBeNull();
    expect(decrypt(key, sealed, Buffer.from('other'))).toBeNull();
  });

  it('packs and unpacks raw bytes', async () => {
    const key = await deriveKey('pw', newKdf(TEST_KDF));
    const packed = packSealed(encrypt(key, Buffer.from('abc'), aad));
    const unpacked = unpackSealed(packed);
    expect(unpacked && decrypt(key, unpacked, aad)?.toString()).toBe('abc');
    expect(unpackSealed(new Uint8Array(5))).toBeNull();
  });

  it('binds the KDF settings into the header data', () => {
    const kdf = newKdf(TEST_KDF);
    expect(headerAad('f', 'p', kdf).equals(headerAad('f', 'p', { ...kdf, N: 2 ** 11 }))).toBe(
      false,
    );
  });
});
