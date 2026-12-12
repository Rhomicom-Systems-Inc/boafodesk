import {
  apiOriginSchema,
  UserFacingError,
  type ApiScope,
  type ApiSecretInfo,
  type SecretStore,
} from '@boafodesk/contracts';
import { z } from 'zod';
import { parseJson, readTextOrNull, SerialQueue, writeFileAtomic } from './files';

/**
 * API client secrets in the vault (decision record 0026, items A and 19).
 * Each value is stored as JSON {value, origins}: the origins it may be sent
 * to. The SecretStore cannot list keys, so main keeps the names per scope in
 * a file of its own (names only, never values).
 */

const storedSchema = z.object({
  value: z.string(),
  origins: z.array(apiOriginSchema).max(100),
});
export type StoredSecret = z.infer<typeof storedSchema>;

const indexSchema = z.object({
  version: z.literal(1),
  scopes: z.record(z.string(), z.array(z.string())),
});

/** Vault key prefix of a collection's environment. */
export const environmentPrefix = (collectionId: string, environmentId: string): string =>
  `api:${collectionId}:env:${environmentId}:`;

/** Vault key prefix of a collection's collection-wide secrets. */
export const collectionPrefix = (collectionId: string): string => `api:${collectionId}:collection:`;

/**
 * Vault key prefix of a scratch tab. The tab id is percent-encoded so a ":"
 * in it cannot make one tab's prefix a prefix of another's.
 */
export const scratchPrefix = (tabId: string): string => `api:scratch:${encodeURIComponent(tabId)}:`;

/** Where api:secret:set, :delete and :list store and look: the environment, else the collection. */
export function storagePrefix(scope: ApiScope): string {
  if (scope.kind === 'scratch') return scratchPrefix(scope.tabId);
  return scope.environmentId === null
    ? collectionPrefix(scope.collectionId)
    : environmentPrefix(scope.collectionId, scope.environmentId);
}

/** Where `{{secret:name}}` looks, in order: the environment, then the collection. */
export function lookupPrefixes(scope: ApiScope): string[] {
  if (scope.kind === 'scratch') return [scratchPrefix(scope.tabId)];
  const prefixes = [collectionPrefix(scope.collectionId)];
  if (scope.environmentId !== null) {
    prefixes.unshift(environmentPrefix(scope.collectionId, scope.environmentId));
  }
  return prefixes;
}

export type SecretRead = { ok: true; secret: StoredSecret } | { ok: false; vaultLocked: boolean };

export class ApiSecrets {
  private index: Map<string, Set<string>> | null = null;
  private readonly queue = new SerialQueue();

  constructor(
    private readonly vault: () => SecretStore,
    private readonly indexFile: string,
  ) {}

  /** Reads one key. A locked vault or a damaged entry is a miss, never an exception. */
  async read(key: string): Promise<SecretRead> {
    const vault = this.vault();
    if (!vault.available()) return { ok: false, vaultLocked: true };
    let text: string | null;
    try {
      text = await vault.get(key);
    } catch {
      return { ok: false, vaultLocked: true };
    }
    if (text === null) return { ok: false, vaultLocked: false };
    const parsed = storedSchema.safeParse(parseJson(text));
    return parsed.success ? { ok: true, secret: parsed.data } : { ok: false, vaultLocked: false };
  }

  set(scope: ApiScope, name: string, value: string): Promise<void> {
    return this.queue.run(async () => {
      const vault = this.writableVault();
      const prefix = storagePrefix(scope);
      await vault.set(prefix + name, JSON.stringify({ value, origins: [] }));
      const names = this.names(prefix);
      if (!names.has(name)) {
        names.add(name);
        await this.saveIndex();
      }
    });
  }

  delete(scope: ApiScope, name: string): Promise<void> {
    return this.queue.run(async () => {
      const prefix = storagePrefix(scope);
      await this.writableVault().delete(prefix + name);
      if (this.names(prefix).delete(name)) await this.saveIndex();
    });
  }

  /** Names and origins stored for the scope. A locked vault shows the names with no origins. */
  async list(scope: ApiScope): Promise<ApiSecretInfo[]> {
    const prefix = storagePrefix(scope);
    const result: ApiSecretInfo[] = [];
    for (const name of [...this.names(prefix)].sort()) {
      const read = await this.read(prefix + name);
      if (read.ok) result.push({ name, origins: read.secret.origins });
      else if (read.vaultLocked) result.push({ name, origins: [] });
    }
    return result;
  }

  /** Adds an origin the user allowed for the secret at `key`. */
  addOrigin(key: string, origin: string): Promise<void> {
    return this.queue.run(async () => {
      const read = await this.read(key);
      if (!read.ok) throw new UserFacingError('The secret is no longer in the vault');
      if (read.secret.origins.includes(origin)) return;
      const origins = [...read.secret.origins, origin].slice(-100);
      await this.writableVault().set(key, JSON.stringify({ value: read.secret.value, origins }));
    });
  }

  /** Deletes every secret under the prefix, e.g. a closed scratch tab's or a deleted environment's. */
  deletePrefix(prefix: string): Promise<void> {
    return this.queue.run(async () => {
      await this.writableVault().deletePrefix(prefix);
      const index = this.loadIndex();
      let changed = false;
      for (const key of [...index.keys()]) {
        if (key.startsWith(prefix)) changed = index.delete(key) || changed;
      }
      if (changed) await this.saveIndex();
    });
  }

  private writableVault(): SecretStore {
    const vault = this.vault();
    if (!vault.available()) throw new UserFacingError('The vault is locked. Unlock it first.');
    return vault;
  }

  private names(prefix: string): Set<string> {
    const index = this.loadIndex();
    let names = index.get(prefix);
    if (!names) {
      names = new Set();
      index.set(prefix, names);
    }
    return names;
  }

  private loadIndex(): Map<string, Set<string>> {
    if (this.index) return this.index;
    const text = readTextOrNull(this.indexFile);
    const parsed = text === null ? null : indexSchema.safeParse(parseJson(text));
    if (parsed && !parsed.success) console.error('apiclient: the secret name index is damaged');
    this.index = new Map(
      Object.entries(parsed?.success ? parsed.data.scopes : {}).map(([prefix, names]) => [
        prefix,
        new Set(names),
      ]),
    );
    return this.index;
  }

  private async saveIndex(): Promise<void> {
    const scopes: Record<string, string[]> = {};
    for (const [prefix, names] of this.loadIndex()) {
      if (names.size > 0) scopes[prefix] = [...names].sort();
    }
    await writeFileAtomic(this.indexFile, JSON.stringify({ version: 1, scopes }, null, 2), 0o600);
  }
}
