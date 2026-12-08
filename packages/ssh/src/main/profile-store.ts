import { sshProfileSchema, type SshProfile } from '@boafodesk/contracts';
import { z } from 'zod';
import { readTextOrNull, SerialQueue, writeFileAtomic } from './files';

const FILE_VERSION = 1;

const fileSchema = z.object({
  version: z.literal(FILE_VERSION),
  profiles: z.array(z.unknown()),
});

type SecretFlags = Pick<SshProfile, 'hasPassword' | 'hasPassphrase'>;

/**
 * Saved SSH profiles in <userData>/ssh-profiles.json. The file holds settings
 * and the hasPassword/hasPassphrase flags main keeps; secrets themselves live
 * only in the SecretStore.
 */
export class ProfileStore {
  private profiles: SshProfile[] | null = null;
  private readonly queue = new SerialQueue();

  constructor(private readonly file: string) {}

  /** Loads the file once. A file that is not valid JSON is an error, so it is never overwritten. */
  private load(): SshProfile[] {
    if (this.profiles) return this.profiles;
    const text = readTextOrNull(this.file);
    if (text === null) {
      this.profiles = [];
      return this.profiles;
    }
    const parsed = fileSchema.safeParse(JSON.parse(text));
    if (!parsed.success)
      throw new Error(`${this.file} is not a profiles file this version can read`);
    const profiles: SshProfile[] = [];
    for (const raw of parsed.data.profiles) {
      const profile = sshProfileSchema.safeParse(raw);
      if (profile.success) profiles.push(profile.data);
      else console.error(`Skipping an invalid SSH profile in ${this.file}`);
    }
    this.profiles = profiles;
    return profiles;
  }

  private async persist(profiles: SshProfile[]): Promise<void> {
    const text = JSON.stringify({ version: FILE_VERSION, profiles }, null, 2) + '\n';
    await writeFileAtomic(this.file, text);
    this.profiles = profiles;
  }

  list(): Promise<SshProfile[]> {
    return this.queue.run(async () => this.load().map((p) => ({ ...p })));
  }

  get(id: string): Promise<SshProfile | null> {
    return this.queue.run(async () => {
      const found = this.load().find((p) => p.id === id);
      return found ? { ...found } : null;
    });
  }

  /** Creates or replaces a profile. `flags` are set by main, never taken from the request. */
  save(profile: SshProfile, flags: SecretFlags): Promise<SshProfile> {
    return this.queue.run(async () => {
      const stored = sshProfileSchema.parse({ ...profile, ...flags });
      const profiles = this.load().filter((p) => p.id !== stored.id);
      const index = this.load().findIndex((p) => p.id === stored.id);
      if (index >= 0) profiles.splice(index, 0, stored);
      else profiles.push(stored);
      await this.persist(profiles);
      return { ...stored };
    });
  }

  /** Updates the secret flags of a profile. No-op if it was deleted meanwhile. */
  setFlags(id: string, flags: Partial<SecretFlags>): Promise<boolean> {
    return this.queue.run(async () => {
      const profiles = this.load();
      const index = profiles.findIndex((p) => p.id === id);
      const current = profiles[index];
      if (!current) return false;
      const next = [...profiles];
      next[index] = { ...current, ...flags };
      await this.persist(next);
      return true;
    });
  }

  delete(id: string): Promise<boolean> {
    return this.queue.run(async () => {
      const profiles = this.load();
      const next = profiles.filter((p) => p.id !== id);
      if (next.length === profiles.length) return false;
      await this.persist(next);
      return true;
    });
  }

  /** Adds profiles whose name is not taken yet. Returns the names that were skipped. */
  addNew(candidates: readonly SshProfile[]): Promise<{ added: number; taken: string[] }> {
    return this.queue.run(async () => {
      const profiles = [...this.load()];
      const names = new Set(profiles.map((p) => p.name));
      const taken: string[] = [];
      let added = 0;
      for (const candidate of candidates) {
        if (names.has(candidate.name)) {
          taken.push(candidate.name);
          continue;
        }
        names.add(candidate.name);
        profiles.push(
          sshProfileSchema.parse({ ...candidate, hasPassword: false, hasPassphrase: false }),
        );
        added += 1;
      }
      if (added > 0) await this.persist(profiles);
      return { added, taken };
    });
  }
}
