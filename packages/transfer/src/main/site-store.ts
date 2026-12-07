import { transferSiteSchema, type TransferSite } from '@kentedesk/contracts';
import { z } from 'zod';
import { readJsonOrNull, SerialQueue, writeFileAtomic } from './files';

const FILE_VERSION = 1;

const fileSchema = z.object({
  version: z.literal(FILE_VERSION),
  sites: z.array(z.unknown()),
});

/**
 * Saved FTP and FTPS sites in <userData>/transfer-sites.json. The file holds
 * settings and the hasPassword flag main keeps. Passwords live only in the
 * SecretStore. A file this version cannot read is an error, so it is never
 * overwritten.
 */
export class SiteStore {
  private sites: TransferSite[] | null = null;
  private readonly queue = new SerialQueue();

  constructor(private readonly file: string) {}

  private load(): TransferSite[] {
    if (this.sites) return this.sites;
    const raw = readJsonOrNull(this.file);
    if (raw === null) {
      this.sites = [];
      return this.sites;
    }
    const parsed = fileSchema.safeParse(raw);
    if (!parsed.success) throw new Error(`${this.file} is not a sites file this version can read`);
    const sites: TransferSite[] = [];
    for (const entry of parsed.data.sites) {
      const site = transferSiteSchema.safeParse(entry);
      if (site.success) sites.push(site.data);
      else console.error(`Skipping an invalid FTP site in ${this.file}`);
    }
    this.sites = sites;
    return sites;
  }

  private async persist(sites: TransferSite[]): Promise<void> {
    const text = JSON.stringify({ version: FILE_VERSION, sites }, null, 2) + '\n';
    await writeFileAtomic(this.file, text);
    this.sites = sites;
  }

  list(): Promise<TransferSite[]> {
    return this.queue.run(async () => this.load().map((site) => ({ ...site })));
  }

  get(id: string): Promise<TransferSite | null> {
    return this.queue.run(async () => {
      const found = this.load().find((site) => site.id === id);
      return found ? { ...found } : null;
    });
  }

  /** Creates or replaces a site, keeping its place in the list. hasPassword is set by main. */
  save(site: TransferSite, hasPassword: boolean): Promise<TransferSite> {
    return this.queue.run(async () => {
      const stored = transferSiteSchema.parse({ ...site, hasPassword });
      const current = this.load();
      const index = current.findIndex((entry) => entry.id === stored.id);
      const next = [...current];
      if (index >= 0) next[index] = stored;
      else next.push(stored);
      await this.persist(next);
      return { ...stored };
    });
  }

  /** Sets hasPassword. False if the site was deleted meanwhile. */
  setHasPassword(id: string, hasPassword: boolean): Promise<boolean> {
    return this.queue.run(async () => {
      const current = this.load();
      const index = current.findIndex((entry) => entry.id === id);
      const site = current[index];
      if (!site) return false;
      if (site.hasPassword === hasPassword) return true;
      const next = [...current];
      next[index] = { ...site, hasPassword };
      await this.persist(next);
      return true;
    });
  }

  delete(id: string): Promise<boolean> {
    return this.queue.run(async () => {
      const current = this.load();
      const next = current.filter((site) => site.id !== id);
      if (next.length === current.length) return false;
      await this.persist(next);
      return true;
    });
  }
}
