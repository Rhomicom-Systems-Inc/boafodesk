import { readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { UserFacingError, type SecretStore, type VaultStatus } from '@boafodesk/contracts';
import { writePrivateFile } from './atomic-write';
import { decrypt, DEFAULT_KDF, encrypt, packSealed, unpackSealed, type KdfParams } from './crypto';
import {
  buildVaultFile,
  decodeExport,
  decryptVaultSecrets,
  encodeExport,
  encryptVaultSecrets,
  MAX_EXPORT_BYTES,
  newDataKey,
  unwrapDataKey,
  vaultFileSchema,
  type VaultFile,
} from './formats';

/** The part of Electron's safeStorage the store uses. Tests pass a fake. */
export interface OsEncryption {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
  /** Called on Linux only. */
  getSelectedStorageBackend(): string;
}

export interface SecretStoreOptions {
  /** The folder for secrets.json and vault.json, normally the user-data folder. */
  readonly folder: string;
  readonly os: OsEncryption;
  readonly platform: NodeJS.Platform;
  /** scrypt cost for new vault and export files. Tests pass a cheaper one. */
  readonly kdf?: KdfParams;
  /** Called after the backend, or the locked state, changed. */
  readonly onStatusChange?: (status: VaultStatus) => void;
}

/** Thrown for every expected failure. Messages never contain a secret or a key name. */
export class SecretStoreError extends UserFacingError {
  constructor(message: string) {
    super(message);
    this.name = 'SecretStoreError';
  }
}

export const OS_FILE = 'secrets.json';
export const VAULT_FILE = 'vault.json';

/** First byte of sealed data, naming the backend that sealed it. */
const SEALED_BY_OS = 0x01;
const SEALED_BY_VAULT = 0x02;

const osFileSchema = z.object({
  version: z.literal(1),
  /** Key to base64 of safeStorage.encryptString(value). */
  secrets: z.record(z.string().min(1).max(1024), z.string().max(4 * 1024 * 1024)),
});

/**
 * True if the OS key store protects data with a real key. On Linux the
 * "basic_text" backend uses a fixed key, which is no protection, and
 * "unknown" means safeStorage was asked too early.
 */
export function osEncryptionUsable(os: OsEncryption, platform: NodeJS.Platform): boolean {
  if (!os.isEncryptionAvailable()) return false;
  if (platform !== 'linux') return true;
  const backend = os.getSelectedStorageBackend();
  return backend !== 'basic_text' && backend !== 'unknown';
}

async function readIfExists(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

function parseJsonFile<T>(text: string, schema: z.ZodType<T>, description: string): T {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new SecretStoreError(`The ${description} is damaged and cannot be read`);
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    throw new SecretStoreError(`The ${description} is damaged or from a newer version`);
  }
  return parsed.data;
}

/**
 * The SecretStore. Secrets live in one of two places:
 *
 * - "os": secrets.json holds each value encrypted with safeStorage.
 * - "vault": vault.json holds all values in one AES-256-GCM block. The key is
 *   in memory only between unlock() and lock().
 *
 * Every read and write runs in one queue, so two writes never race on a file.
 */
export class VaultSecretStore implements SecretStore {
  private readonly osPath: string;
  private readonly vaultPath: string;
  private readonly kdf: KdfParams;
  private queue: Promise<void> = Promise.resolve();
  private dataKey: Buffer | null = null;
  private vaultSecrets: Map<string, string> | null = null;

  private constructor(
    private readonly options: SecretStoreOptions,
    private readonly osAvailable: boolean,
    /** Key to base64 ciphertext from safeStorage. */
    private osSecrets: Map<string, string>,
    private vaultFile: VaultFile | null,
  ) {
    this.osPath = join(options.folder, OS_FILE);
    this.vaultPath = join(options.folder, VAULT_FILE);
    this.kdf = options.kdf ?? DEFAULT_KDF;
  }

  static async open(options: SecretStoreOptions): Promise<VaultSecretStore> {
    const osText = await readIfExists(join(options.folder, OS_FILE));
    const vaultText = await readIfExists(join(options.folder, VAULT_FILE));
    const osFile = osText === null ? null : parseJsonFile(osText, osFileSchema, 'secrets file');
    const vaultFile =
      vaultText === null ? null : parseJsonFile(vaultText, vaultFileSchema, 'vault file');
    return new VaultSecretStore(
      options,
      osEncryptionUsable(options.os, options.platform),
      new Map(Object.entries(osFile?.secrets ?? {})),
      vaultFile,
    );
  }

  status(): VaultStatus {
    const vaultExists = this.vaultFile !== null;
    return {
      backend: vaultExists ? 'vault' : this.osAvailable ? 'os' : 'none',
      osAvailable: this.osAvailable,
      vaultExists,
      locked: vaultExists && this.dataKey === null,
    };
  }

  available(): boolean {
    const { backend, locked } = this.status();
    return backend !== 'none' && !locked;
  }

  get(key: string): Promise<string | null> {
    return this.run(async () => {
      const backend = this.usableBackend({ allowNone: true });
      if (backend === 'none') return null;
      if (backend === 'vault') return this.vaultSecrets?.get(key) ?? null;
      const blob = this.osSecrets.get(key);
      return blob === undefined ? null : this.osDecrypt(blob);
    });
  }

  set(key: string, value: string): Promise<void> {
    if (key === '') return Promise.reject(new SecretStoreError('A secret needs a key'));
    return this.run(async () => {
      const backend = this.usableBackend({ allowNone: false });
      if (backend === 'vault') {
        const next = new Map(this.vaultSecrets);
        next.set(key, value);
        await this.saveVaultSecrets(next);
      } else {
        const next = new Map(this.osSecrets);
        next.set(key, this.osEncrypt(value));
        await this.saveOsSecrets(next);
      }
    });
  }

  delete(key: string): Promise<void> {
    return this.removeWhere((candidate) => candidate === key);
  }

  deletePrefix(prefix: string): Promise<void> {
    return this.removeWhere((candidate) => candidate.startsWith(prefix));
  }

  seal(data: string): Uint8Array {
    const backend = this.usableBackend({ allowNone: false });
    if (backend === 'os') {
      return Buffer.concat([Buffer.from([SEALED_BY_OS]), this.options.os.encryptString(data)]);
    }
    const plain = Buffer.from(data, 'utf8');
    try {
      const sealed = encrypt(this.requireDataKey(), plain, Buffer.from([SEALED_BY_VAULT]));
      return Buffer.concat([Buffer.from([SEALED_BY_VAULT]), packSealed(sealed)]);
    } finally {
      plain.fill(0);
    }
  }

  unseal(data: Uint8Array): string {
    const backend = this.usableBackend({ allowNone: false });
    const marker = data[0];
    const body = data.subarray(1);
    if (backend === 'os') {
      if (marker !== SEALED_BY_OS) throw new SecretStoreError('The data was not sealed here');
      try {
        return this.options.os.decryptString(Buffer.from(body));
      } catch {
        throw new SecretStoreError('The data was not sealed here');
      }
    }
    const sealed = marker === SEALED_BY_VAULT ? unpackSealed(body) : null;
    const plain =
      sealed === null
        ? null
        : decrypt(this.requireDataKey(), sealed, Buffer.from([SEALED_BY_VAULT]));
    if (plain === null) throw new SecretStoreError('The data was not sealed by this vault');
    try {
      return plain.toString('utf8');
    } finally {
      plain.fill(0);
    }
  }

  /**
   * Creates the vault and moves the OS-backend secrets into it. The vault
   * file is written before secrets.json is removed, so a crash in between
   * leaves both, and the next unlock finishes the move.
   */
  createVault(password: string): Promise<VaultStatus> {
    return this.run(async () => {
      if (this.vaultFile !== null) throw new SecretStoreError('A vault already exists');
      const secrets = this.osAvailable ? this.decryptAllOs() : new Map<string, string>();
      const dataKey = newDataKey();
      try {
        const file = await buildVaultFile(password, dataKey, secrets, this.kdf);
        await writePrivateFile(this.vaultPath, JSON.stringify(file));
        this.vaultFile = file;
      } catch (error) {
        dataKey.fill(0);
        throw error;
      }
      this.dataKey = dataKey;
      this.vaultSecrets = secrets;
      try {
        if (this.osAvailable) await this.saveOsSecrets(new Map());
      } finally {
        this.changed();
      }
      return this.status();
    });
  }

  /** False for a wrong password. Throws if there is no vault or the file is damaged. */
  unlock(password: string): Promise<boolean> {
    return this.run(async () => {
      const file = this.requireVaultFile();
      if (this.dataKey !== null) return true;
      const dataKey = await unwrapDataKey(file, password);
      if (dataKey === null) return false;
      const secrets = decryptVaultSecrets(dataKey, file);
      if (secrets === null) {
        dataKey.fill(0);
        throw new SecretStoreError('The vault file is damaged and cannot be read');
      }
      this.dataKey = dataKey;
      this.vaultSecrets = secrets;
      try {
        await this.finishMigration();
      } finally {
        this.changed();
      }
      return true;
    });
  }

  /** Wipes the key from memory. */
  lock(): Promise<VaultStatus> {
    return this.run(async () => {
      if (this.dataKey === null) return this.status();
      this.dataKey.fill(0);
      this.dataKey = null;
      this.vaultSecrets = null;
      return this.changed();
    });
  }

  /**
   * Re-encrypts the vault under a new password and a new data key. Data
   * sealed before the change can no longer be unsealed. False if
   * `oldPassword` is wrong. Leaves the locked state as it was.
   */
  changePassword(oldPassword: string, newPassword: string): Promise<boolean> {
    return this.run(async () => {
      const file = this.requireVaultFile();
      const oldKey = await unwrapDataKey(file, oldPassword);
      if (oldKey === null) return false;
      const secrets = decryptVaultSecrets(oldKey, file);
      oldKey.fill(0);
      if (secrets === null) {
        throw new SecretStoreError('The vault file is damaged and cannot be read');
      }
      const newKey = newDataKey();
      try {
        const next = await buildVaultFile(newPassword, newKey, secrets, this.kdf);
        await writePrivateFile(this.vaultPath, JSON.stringify(next));
        this.vaultFile = next;
      } catch (error) {
        newKey.fill(0);
        throw error;
      }
      if (this.dataKey === null) {
        newKey.fill(0);
      } else {
        this.dataKey.fill(0);
        this.dataKey = newKey;
        this.vaultSecrets = secrets;
      }
      return true;
    });
  }

  /** Writes every secret to `path`, encrypted with `passphrase`. */
  exportTo(path: string, passphrase: string): Promise<void> {
    return this.run(async () => {
      const backend = this.usableBackend({ allowNone: false });
      const secrets = backend === 'vault' ? new Map(this.vaultSecrets) : this.decryptAllOs();
      await writePrivateFile(path, await encodeExport(secrets, passphrase, this.kdf));
    });
  }

  /** Merges the secrets in an export file. Imported values replace saved ones with the same key. */
  importFrom(path: string, passphrase: string): Promise<{ ok: boolean; imported: number }> {
    return this.run(async () => {
      const backend = this.usableBackend({ allowNone: false });
      if ((await stat(path)).size > MAX_EXPORT_BYTES) {
        throw new SecretStoreError('The file is too large to be a secrets export');
      }
      const imported = await decodeExport(await readFile(path, 'utf8'), passphrase);
      if (imported === null) return { ok: false, imported: 0 };
      if (backend === 'vault') {
        await this.saveVaultSecrets(new Map([...(this.vaultSecrets ?? []), ...imported]));
      } else {
        const next = new Map(this.osSecrets);
        for (const [key, value] of imported) next.set(key, this.osEncrypt(value));
        await this.saveOsSecrets(next);
      }
      return { ok: true, imported: imported.size };
    });
  }

  // ---- Internals ----

  private run<T>(task: () => Promise<T>): Promise<T> {
    const result = this.queue.then(task);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private changed(): VaultStatus {
    const status = this.status();
    this.options.onStatusChange?.(status);
    return status;
  }

  /** The backend to use now. Throws if secrets cannot be used. */
  private usableBackend(options: { allowNone: true }): 'os' | 'vault' | 'none';
  private usableBackend(options: { allowNone: false }): 'os' | 'vault';
  private usableBackend(options: { allowNone: boolean }): 'os' | 'vault' | 'none' {
    const { backend, locked } = this.status();
    if (locked) throw new SecretStoreError('The vault is locked');
    if (backend === 'none' && !options.allowNone) {
      throw new SecretStoreError(
        'No secure place to save secrets is available. Create a vault with a master password first',
      );
    }
    return backend;
  }

  private requireVaultFile(): VaultFile {
    if (this.vaultFile === null) throw new SecretStoreError('No vault exists');
    return this.vaultFile;
  }

  private requireDataKey(): Buffer {
    if (this.dataKey === null) throw new SecretStoreError('The vault is locked');
    return this.dataKey;
  }

  private removeWhere(matches: (key: string) => boolean): Promise<void> {
    return this.run(async () => {
      const backend = this.usableBackend({ allowNone: true });
      if (backend === 'none') return;
      const source = backend === 'vault' ? (this.vaultSecrets ?? new Map()) : this.osSecrets;
      const next = new Map([...source].filter(([key]) => !matches(key)));
      if (next.size === source.size) return;
      if (backend === 'vault') await this.saveVaultSecrets(next);
      else await this.saveOsSecrets(next);
    });
  }

  private osEncrypt(value: string): string {
    return this.options.os.encryptString(value).toString('base64');
  }

  private osDecrypt(blob: string): string {
    try {
      return this.options.os.decryptString(Buffer.from(blob, 'base64'));
    } catch {
      throw new SecretStoreError('A saved secret could not be decrypted with the OS key store');
    }
  }

  private decryptAllOs(): Map<string, string> {
    const secrets = new Map<string, string>();
    for (const [key, blob] of this.osSecrets) secrets.set(key, this.osDecrypt(blob));
    return secrets;
  }

  /** Moves secrets left in secrets.json by an interrupted createVault. Vault values win. */
  private async finishMigration(): Promise<void> {
    if (!this.osAvailable || this.osSecrets.size === 0) return;
    const next = new Map(this.decryptAllOs());
    for (const [key, value] of this.vaultSecrets ?? []) next.set(key, value);
    await this.saveVaultSecrets(next);
    await this.saveOsSecrets(new Map());
  }

  private async saveVaultSecrets(secrets: Map<string, string>): Promise<void> {
    const file = this.requireVaultFile();
    const next: VaultFile = {
      ...file,
      secrets: encryptVaultSecrets(this.requireDataKey(), secrets),
    };
    await writePrivateFile(this.vaultPath, JSON.stringify(next));
    this.vaultFile = next;
    this.vaultSecrets = secrets;
  }

  private async saveOsSecrets(secrets: Map<string, string>): Promise<void> {
    if (secrets.size === 0) {
      await rm(this.osPath, { force: true });
    } else {
      const file = { version: 1, secrets: Object.fromEntries(secrets) };
      await writePrivateFile(this.osPath, JSON.stringify(file));
    }
    this.osSecrets = secrets;
  }
}
