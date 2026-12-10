import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { UserFacingError } from '@boafodesk/contracts';
import {
  decrypt,
  deriveKey,
  encrypt,
  fromStored,
  headerAad,
  KEY_BYTES,
  kdfSchema,
  newKdf,
  sealedSchema,
  toStored,
  type KdfParams,
  type StoredKdf,
} from './crypto';

/**
 * The two password-protected file formats: the vault file in user data, and
 * the export file the user saves elsewhere. Both are JSON with a format name
 * and a version, so later versions can read older files.
 */

const secretKey = z.string().min(1).max(1024);
const secretValue = z.string().max(1024 * 1024);
const secretMapSchema = z.record(secretKey, secretValue);

function encodeSecrets(secrets: ReadonlyMap<string, string>): Buffer {
  return Buffer.from(JSON.stringify(Object.fromEntries(secrets)), 'utf8');
}

/** Parses decrypted bytes and wipes them. Null if they are not a secret map. */
function decodeSecrets(bytes: Buffer): Map<string, string> | null {
  try {
    const parsed = secretMapSchema.safeParse(JSON.parse(bytes.toString('utf8')));
    return parsed.success ? new Map(Object.entries(parsed.data)) : null;
  } catch {
    return null;
  } finally {
    bytes.fill(0);
  }
}

// ---- Vault file ----

export const VAULT_FORMAT = 'boafodesk-vault';

/**
 * A random data key encrypts the secrets and sealed data. The data key is
 * stored wrapped (encrypted) with a key derived from the master password. A
 * wrong password fails to unwrap the data key; a damaged secrets block fails
 * on its own, so the two cases can be told apart.
 */
export const vaultFileSchema = z.object({
  format: z.literal(VAULT_FORMAT),
  version: z.literal(1),
  kdf: kdfSchema,
  key: sealedSchema,
  secrets: sealedSchema,
});
export type VaultFile = z.infer<typeof vaultFileSchema>;

const SECRETS_AAD = Buffer.from(JSON.stringify([VAULT_FORMAT, 1, 'secrets']), 'utf8');

export function newDataKey(): Buffer {
  return randomBytes(KEY_BYTES);
}

/** Builds a vault file for `secrets`, with the data key wrapped by `password`. */
export async function buildVaultFile(
  password: string,
  dataKey: Buffer,
  secrets: ReadonlyMap<string, string>,
  params: KdfParams,
): Promise<VaultFile> {
  const kdf = newKdf(params);
  const wrappingKey = await deriveKey(password, kdf);
  try {
    const key = encrypt(wrappingKey, dataKey, headerAad(VAULT_FORMAT, 'key', kdf));
    return {
      format: VAULT_FORMAT,
      version: 1,
      kdf,
      key: toStored(key),
      secrets: encryptVaultSecrets(dataKey, secrets),
    };
  } finally {
    wrappingKey.fill(0);
  }
}

/** The data key, or null if `password` is wrong. */
export async function unwrapDataKey(file: VaultFile, password: string): Promise<Buffer | null> {
  const wrappingKey = await deriveKey(password, file.kdf);
  try {
    const key = decrypt(
      wrappingKey,
      fromStored(file.key),
      headerAad(VAULT_FORMAT, 'key', file.kdf),
    );
    if (key !== null && key.length !== KEY_BYTES) {
      key.fill(0);
      return null;
    }
    return key;
  } finally {
    wrappingKey.fill(0);
  }
}

export function encryptVaultSecrets(
  dataKey: Buffer,
  secrets: ReadonlyMap<string, string>,
): VaultFile['secrets'] {
  const plain = encodeSecrets(secrets);
  try {
    return toStored(encrypt(dataKey, plain, SECRETS_AAD));
  } finally {
    plain.fill(0);
  }
}

/** The secrets, or null if the block was changed or the key does not match. */
export function decryptVaultSecrets(dataKey: Buffer, file: VaultFile): Map<string, string> | null {
  const plain = decrypt(dataKey, fromStored(file.secrets), SECRETS_AAD);
  return plain === null ? null : decodeSecrets(plain);
}

// ---- Export file ----

export const EXPORT_FORMAT = 'boafodesk-secrets-export';
export const EXPORT_EXTENSION = 'kdsecrets';
/** Export files larger than this are refused before parsing. */
export const MAX_EXPORT_BYTES = 64 * 1024 * 1024;

const exportFileSchema = z.object({
  format: z.literal(EXPORT_FORMAT),
  version: z.literal(1),
  kdf: kdfSchema,
  secrets: sealedSchema,
});

export class ExportFormatError extends UserFacingError {
  constructor() {
    super('The file is not a Boafodesk secrets export, or it is from a newer version');
    this.name = 'ExportFormatError';
  }
}

export async function encodeExport(
  secrets: ReadonlyMap<string, string>,
  passphrase: string,
  params: KdfParams,
): Promise<string> {
  const kdf: StoredKdf = newKdf(params);
  const key = await deriveKey(passphrase, kdf);
  const plain = encodeSecrets(secrets);
  try {
    const sealed = encrypt(key, plain, headerAad(EXPORT_FORMAT, 'secrets', kdf));
    return JSON.stringify({ format: EXPORT_FORMAT, version: 1, kdf, secrets: toStored(sealed) });
  } finally {
    key.fill(0);
    plain.fill(0);
  }
}

/**
 * The secrets in an export file, or null if `passphrase` is wrong or the file
 * was changed. Throws ExportFormatError if the file is not an export.
 */
export async function decodeExport(
  text: string,
  passphrase: string,
): Promise<Map<string, string> | null> {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new ExportFormatError();
  }
  const parsed = exportFileSchema.safeParse(json);
  if (!parsed.success) throw new ExportFormatError();
  const file = parsed.data;
  const key = await deriveKey(passphrase, file.kdf);
  try {
    const plain = decrypt(
      key,
      fromStored(file.secrets),
      headerAad(EXPORT_FORMAT, 'secrets', file.kdf),
    );
    return plain === null ? null : decodeSecrets(plain);
  } finally {
    key.fill(0);
  }
}
