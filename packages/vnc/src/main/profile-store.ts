import { vncProfileSchema, type VncProfile } from '@boafodesk/contracts';
import { z } from 'zod';
import { readJsonOrNull, SerialQueue, writeFileAtomic } from './files';

const FILE_VERSION = 1;

const fileSchema = z.object({
  version: z.literal(FILE_VERSION),
  profiles: z.array(z.unknown()),
});

/**
 * Saved VNC connections in <userData>/vnc-profiles.json. The file holds
 * settings and the hasPassword flag main keeps. Passwords live only in the
 * SecretStore. A file this version cannot read is an error, so it is never
 * overwritten.
 */
export class VncProfileStore {
  private profiles: VncProfile[] | null = null;
  private readonly queue = new SerialQueue();

  constructor(private readonly file: string) {}

  private load(): VncProfile[] {
    if (this.profiles) return this.profiles;
    const raw = readJsonOrNull(this.file);
    if (raw === null) {
      this.profiles = [];
      return this.profiles;
    }
    const parsed = fileSchema.safeParse(raw);
    if (!parsed.success)
      throw new Error(`${this.file} is not a VNC profiles file this version can read`);
    const profiles: VncProfile[] = [];
    for (const entry of parsed.data.profiles) {
      const profile = vncProfileSchema.safeParse(entry);
      if (profile.success) profiles.push(profile.data);
      else console.error(`Skipping an invalid VNC profile in ${this.file}`);
    }
    this.profiles = profiles;
    return profiles;
  }

  private async persist(profiles: VncProfile[]): Promise<void> {
    const text = JSON.stringify({ version: FILE_VERSION, profiles }, null, 2) + '\n';
    await writeFileAtomic(this.file, text);
    this.profiles = profiles;
  }

  list(): Promise<VncProfile[]> {
    return this.queue.run(async () => this.load().map((profile) => ({ ...profile })));
  }

  get(id: string): Promise<VncProfile | null> {
    return this.queue.run(async () => {
      const found = this.load().find((profile) => profile.id === id);
      return found ? { ...found } : null;
    });
  }

  /** Creates or replaces a profile, keeping its place in the list. hasPassword is set by main. */
  save(profile: VncProfile, hasPassword: boolean): Promise<VncProfile> {
    return this.queue.run(async () => {
      const stored = vncProfileSchema.parse({ ...profile, hasPassword });
      const current = this.load();
      const index = current.findIndex((entry) => entry.id === stored.id);
      const next = [...current];
      if (index >= 0) next[index] = stored;
      else next.push(stored);
      await this.persist(next);
      return { ...stored };
    });
  }

  /** Sets hasPassword. False if the profile was deleted meanwhile. */
  setHasPassword(id: string, hasPassword: boolean): Promise<boolean> {
    return this.queue.run(async () => {
      const current = this.load();
      const index = current.findIndex((entry) => entry.id === id);
      const profile = current[index];
      if (!profile) return false;
      if (profile.hasPassword === hasPassword) return true;
      const next = [...current];
      next[index] = { ...profile, hasPassword };
      await this.persist(next);
      return true;
    });
  }

  delete(id: string): Promise<boolean> {
    return this.queue.run(async () => {
      const current = this.load();
      const next = current.filter((profile) => profile.id !== id);
      if (next.length === current.length) return false;
      await this.persist(next);
      return true;
    });
  }
}
