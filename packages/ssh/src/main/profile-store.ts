import { copyFileSync, renameSync } from 'node:fs';
import { sshProfileSchema, UserFacingError, type SshProfile } from '@boafodesk/contracts';
import { z } from 'zod';
import { readTextOrNull, SerialQueue, writeFileAtomic } from './files';

const FILE_VERSION = 1;

const fileSchema = z.object({
  version: z.literal(FILE_VERSION),
  profiles: z.array(z.unknown()),
});

const newerSchema = z.object({ version: z.number().int().gt(FILE_VERSION) });

/** Parses the file text, or returns null when it is not JSON. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

type SecretFlags = Pick<SshProfile, 'hasPassword' | 'hasPassphrase'>;

/**
 * Saved SSH profiles in <userData>/ssh-profiles.json. The file holds settings
 * and the hasPassword/hasPassphrase flags main keeps; secrets themselves live
 * only in the SecretStore.
 */
export class ProfileStore {
  private profiles: SshProfile[] | null = null;
  private readonly queue = new SerialQueue();
  /** Where a damaged file was moved, until list() has reported it once. */
  private movedTo: string | null = null;
  /** Some profiles were skipped on load, so the next write keeps a copy of the old file. */
  private backupBeforeWrite = false;

  constructor(
    private readonly file: string,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Loads the file once. A file that cannot be read, or that a newer version
   * wrote, is an error and is left alone. A file that is not JSON, or not a
   * profiles file, is moved aside and the list starts empty.
   */
  private load(): SshProfile[] {
    if (this.profiles) return this.profiles;
    let text: string | null;
    try {
      text = readTextOrNull(this.file);
    } catch (error) {
      throw new UserFacingError(`Cannot read the saved SSH profiles: ${errorText(error)}`);
    }
    if (text === null) {
      this.profiles = [];
      return this.profiles;
    }
    const json = parseJson(text);
    const parsed = fileSchema.safeParse(json);
    if (!parsed.success) {
      if (newerSchema.safeParse(json).success) {
        throw new UserFacingError(
          'The saved SSH profiles were written by a newer version of Boafodesk. Update the app to use them.',
        );
      }
      this.quarantine();
      this.profiles = [];
      return this.profiles;
    }
    const profiles: SshProfile[] = [];
    for (const raw of parsed.data.profiles) {
      const profile = sshProfileSchema.safeParse(raw);
      if (profile.success) profiles.push(profile.data);
      else {
        console.error(`Skipping an invalid SSH profile in ${this.file}`);
        this.backupBeforeWrite = true;
      }
    }
    this.profiles = profiles;
    return profiles;
  }

  /** Moves a damaged file aside, so its contents are kept and a new list can be saved. */
  private quarantine(): void {
    const target = `${this.file}.corrupt-${this.now()}`;
    try {
      renameSync(this.file, target);
    } catch (error) {
      throw new UserFacingError(
        `The saved SSH profiles file is damaged and could not be moved aside: ${errorText(error)}`,
      );
    }
    console.error(`Moved a damaged SSH profiles file to ${target}`);
    this.movedTo = target;
  }

  private async persist(profiles: SshProfile[]): Promise<void> {
    if (this.backupBeforeWrite) {
      copyFileSync(this.file, `${this.file}.bak`);
      this.backupBeforeWrite = false;
    }
    const text = JSON.stringify({ version: FILE_VERSION, profiles }, null, 2) + '\n';
    await writeFileAtomic(this.file, text);
    this.profiles = profiles;
  }

  /** The first call after a damaged file was moved aside reports that once. */
  list(): Promise<SshProfile[]> {
    return this.queue.run(async () => {
      const profiles = this.load();
      const movedTo = this.movedTo;
      if (movedTo !== null) {
        this.movedTo = null;
        throw new UserFacingError(
          `The saved SSH profiles file was damaged and was moved to ${movedTo}. Starting with an empty list.`,
        );
      }
      return profiles.map((p) => ({ ...p }));
    });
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
