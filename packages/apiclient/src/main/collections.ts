import { lstat, open, readdir, realpath, rm } from 'node:fs/promises';
import { join, sep } from 'node:path';
import {
  API_COLLECTION_MANIFEST,
  API_ENVIRONMENTS_FILE,
  API_REQUEST_FILE_MAX_BYTES,
  API_REQUEST_FILE_SUFFIX,
  apiCollectionIdSchema,
  apiCollectionManifestSchema,
  apiEnvironmentsFileSchema,
  apiRequestFileSchema,
  apiRequestSlugSchema,
  UserFacingError,
  type ApiCollection,
  type ApiCollectionManifest,
  type ApiCollectionSummary,
  type ApiEnvironmentsFile,
  type ApiRequestEntry,
  type ApiRequestTemplate,
} from '@boafodesk/contracts';
import { z } from 'zod';
import {
  isAbsent,
  messageOf,
  parseJson,
  readTextOrNull,
  SerialQueue,
  writeFileAtomic,
} from './files';

/**
 * Collections are folders the user picked (decision record 0026, item 6):
 * boafodesk-collection.json, environments.json and one <slug>.request.json
 * per request. Their contents may come from git, so every read is capped
 * and checked, and a symbolic link that leads out of the folder is refused.
 * Main remembers the collections it knows in a list under user data.
 */

const listSchema = z.object({
  version: z.literal(1),
  collections: z.array(
    z.object({ id: apiCollectionIdSchema, name: z.string().min(1).max(256), path: z.string() }),
  ),
});
type Known = z.infer<typeof listSchema>['collections'][number];

/** Files a fresh folder may already hold and still count as empty. */
const IGNORED_IN_EMPTY = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

const LIST_MAX = 1000;
const ENTRIES_MAX = 10_000;

export type ReadOutcome =
  { kind: 'text'; text: string } | { kind: 'absent' } | { kind: 'refused'; reason: string };

/**
 * Reads `name` in `folder` with a size cap. A symbolic link is followed only
 * if it stays inside the folder.
 */
export async function readInFolder(
  folder: string,
  name: string,
  maxBytes: number,
): Promise<ReadOutcome> {
  const path = join(folder, name);
  try {
    const link = await lstat(path);
    if (link.isSymbolicLink()) {
      const [target, root] = await Promise.all([realpath(path), realpath(folder)]);
      if (!target.startsWith(root + sep)) {
        return { kind: 'refused', reason: 'A link to a file outside the collection folder' };
      }
    }
    const handle = await open(path, 'r');
    try {
      const stats = await handle.stat();
      if (!stats.isFile()) return { kind: 'refused', reason: 'Not a file' };
      if (stats.size > maxBytes) return { kind: 'refused', reason: 'The file is too large' };
      const buffer = Buffer.alloc(maxBytes + 1);
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      if (bytesRead > maxBytes) return { kind: 'refused', reason: 'The file is too large' };
      return { kind: 'text', text: buffer.subarray(0, bytesRead).toString('utf8') };
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (isAbsent(error)) return { kind: 'absent' };
    return { kind: 'refused', reason: messageOf(error).slice(0, 512) };
  }
}

/** A file name for a request: lower case letters, digits and hyphens, unused, never reserved. */
export function slugFromName(name: string, taken: ReadonlySet<string>): string {
  let base = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+/, '')
    .slice(0, 72)
    .replace(/-+$/, '');
  if (base === '') base = 'request';
  if (!apiRequestSlugSchema.safeParse(base).success) base = `${base}-request`;
  let slug = base;
  for (let n = 2; taken.has(slug); n += 1) slug = `${base}-${n}`;
  return slug;
}

const jsonText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

export class Collections {
  private known: Known[] | null = null;
  private readonly queue = new SerialQueue();

  constructor(
    private readonly listFile: string,
    private readonly newId: () => string,
  ) {}

  /** The collections main knows, newest first, with whether each can still be read. */
  async list(): Promise<ApiCollectionSummary[]> {
    const summaries: ApiCollectionSummary[] = [];
    for (const entry of this.load()) {
      const manifest = await this.readManifest(entry.path);
      summaries.push({
        id: entry.id,
        name: manifest?.id === entry.id ? manifest.name : entry.name,
        path: entry.path,
        available: manifest?.id === entry.id,
      });
    }
    return summaries;
  }

  /** Writes a manifest into an empty folder and remembers the collection. */
  create(folder: string, name: string): Promise<ApiCollection> {
    return this.queue.run(async () => {
      let names: string[];
      try {
        names = await readdir(folder);
      } catch (error) {
        throw new UserFacingError(`Cannot read the folder: ${messageOf(error)}`);
      }
      if (names.includes(API_COLLECTION_MANIFEST)) {
        throw new UserFacingError('This folder already holds a collection. Open it instead.');
      }
      if (names.some((entry) => !IGNORED_IN_EMPTY.has(entry))) {
        throw new UserFacingError('Choose an empty folder for a new collection.');
      }
      const manifest: ApiCollectionManifest = { version: 1, id: this.newId(), name };
      await writeFileAtomic(join(folder, API_COLLECTION_MANIFEST), jsonText(manifest));
      await this.remember({ id: manifest.id, name, path: folder });
      return this.read(manifest.id);
    });
  }

  /** Remembers a folder that holds a manifest. A known id moves to the new folder. */
  open(folder: string): Promise<ApiCollection> {
    return this.queue.run(async () => {
      const outcome = await readInFolder(
        folder,
        API_COLLECTION_MANIFEST,
        API_REQUEST_FILE_MAX_BYTES,
      );
      if (outcome.kind === 'absent') {
        throw new UserFacingError(`This folder has no ${API_COLLECTION_MANIFEST}.`);
      }
      if (outcome.kind === 'refused') {
        throw new UserFacingError(`Cannot read ${API_COLLECTION_MANIFEST}: ${outcome.reason}`);
      }
      const manifest = apiCollectionManifestSchema.safeParse(parseJson(outcome.text));
      if (!manifest.success) {
        throw new UserFacingError(`${API_COLLECTION_MANIFEST} is not a valid collection manifest.`);
      }
      await this.remember({ id: manifest.data.id, name: manifest.data.name, path: folder });
      return this.read(manifest.data.id);
    });
  }

  /** The collection's manifest and request files, read again from disk. */
  async read(collectionId: string): Promise<ApiCollection> {
    const entry = this.entry(collectionId);
    const manifest = await this.readManifest(entry.path);
    if (manifest?.id !== collectionId) {
      return { ...entry, available: false, requests: [], skipped: [] };
    }
    const requests: ApiRequestEntry[] = [];
    const skipped: ApiCollection['skipped'] = [];
    let names: string[] = [];
    try {
      names = (await readdir(entry.path)).filter((name) => name.endsWith(API_REQUEST_FILE_SUFFIX));
    } catch (error) {
      skipped.push({
        file: '.',
        reason: `Cannot list the folder: ${messageOf(error)}`.slice(0, 512),
      });
    }
    for (const file of names.sort().slice(0, ENTRIES_MAX)) {
      const slug = file.slice(0, -API_REQUEST_FILE_SUFFIX.length);
      const shown = file.slice(0, 1024);
      if (!apiRequestSlugSchema.safeParse(slug).success) {
        skipped.push({
          file: shown,
          reason: 'Not a valid request file name (lower case, digits and hyphens)',
        });
        continue;
      }
      const result = await this.readRequestFile(entry.path, slug);
      if (result.ok) {
        requests.push({ slug, name: result.template.name, method: result.template.method });
      } else {
        skipped.push({ file: shown, reason: result.reason });
      }
    }
    requests.sort((a, b) => a.name.localeCompare(b.name));
    return {
      id: collectionId,
      name: manifest.name,
      path: entry.path,
      available: true,
      requests,
      skipped,
    };
  }

  rename(collectionId: string, name: string): Promise<ApiCollectionSummary> {
    return this.queue.run(async () => {
      const entry = this.entry(collectionId);
      const manifest = await this.requireManifest(entry.path, collectionId);
      await writeFileAtomic(
        join(entry.path, API_COLLECTION_MANIFEST),
        jsonText({ ...manifest, name }),
      );
      await this.remember({ ...entry, name });
      return { id: collectionId, name, path: entry.path, available: true };
    });
  }

  /** Forgets the collection. Its folder stays as it is. */
  forget(collectionId: string): Promise<void> {
    return this.queue.run(async () => {
      const list = this.load();
      const next = list.filter((entry) => entry.id !== collectionId);
      if (next.length !== list.length) await this.saveList(next);
    });
  }

  /** The collection's name, or null when main does not know it. */
  nameOf(collectionId: string): string | null {
    return this.load().find((entry) => entry.id === collectionId)?.name ?? null;
  }

  async getRequest(collectionId: string, slug: string): Promise<ApiRequestTemplate> {
    const folder = await this.folder(collectionId);
    const result = await this.readRequestFile(folder, slug);
    if (!result.ok) throw new UserFacingError(`Cannot open the request: ${result.reason}`);
    return result.template;
  }

  /** Writes the request file. slug null picks a new file name from the template's name. */
  saveRequest(
    collectionId: string,
    slug: string | null,
    template: ApiRequestTemplate,
  ): Promise<string> {
    return this.queue.run(async () => {
      const folder = await this.folder(collectionId);
      const target = slug ?? slugFromName(template.name, await this.slugs(folder));
      await this.writeRequest(folder, target, template);
      return target;
    });
  }

  renameRequest(collectionId: string, slug: string, name: string): Promise<string> {
    return this.queue.run(async () => {
      const folder = await this.folder(collectionId);
      const result = await this.readRequestFile(folder, slug);
      if (!result.ok) throw new UserFacingError(`Cannot open the request: ${result.reason}`);
      const taken = await this.slugs(folder);
      taken.delete(slug);
      const next = slugFromName(name, taken);
      await this.writeRequest(folder, next, { ...result.template, name });
      if (next !== slug) await rm(join(folder, slug + API_REQUEST_FILE_SUFFIX), { force: true });
      return next;
    });
  }

  deleteRequest(collectionId: string, slug: string): Promise<void> {
    return this.queue.run(async () => {
      const folder = await this.folder(collectionId);
      await rm(join(folder, slug + API_REQUEST_FILE_SUFFIX), { force: true });
    });
  }

  async getEnvironments(collectionId: string): Promise<ApiEnvironmentsFile> {
    const folder = await this.folder(collectionId);
    const outcome = await readInFolder(folder, API_ENVIRONMENTS_FILE, API_REQUEST_FILE_MAX_BYTES);
    if (outcome.kind === 'absent') return { version: 1, environments: [] };
    if (outcome.kind === 'refused') {
      throw new UserFacingError(`Cannot read ${API_ENVIRONMENTS_FILE}: ${outcome.reason}`);
    }
    const parsed = apiEnvironmentsFileSchema.safeParse(parseJson(outcome.text));
    if (!parsed.success) throw new UserFacingError(`${API_ENVIRONMENTS_FILE} is not valid.`);
    return parsed.data;
  }

  /** Writes environments.json. Returns the ids of environments that are gone. */
  saveEnvironments(collectionId: string, file: ApiEnvironmentsFile): Promise<string[]> {
    return this.queue.run(async () => {
      const ids = file.environments.map((environment) => environment.id);
      if (new Set(ids).size !== ids.length) {
        throw new UserFacingError('Two environments have the same id.');
      }
      // A damaged old file cannot say which environments went away, so none did.
      const before = await this.getEnvironments(collectionId).catch((): ApiEnvironmentsFile => ({
        version: 1,
        environments: [],
      }));
      const folder = await this.folder(collectionId);
      const text = jsonText(file);
      if (Buffer.byteLength(text) > API_REQUEST_FILE_MAX_BYTES) {
        throw new UserFacingError('The environments are too large to save.');
      }
      await writeFileAtomic(join(folder, API_ENVIRONMENTS_FILE), text);
      return before.environments
        .map((environment) => environment.id)
        .filter((id) => !ids.includes(id));
    });
  }

  private async writeRequest(
    folder: string,
    slug: string,
    template: ApiRequestTemplate,
  ): Promise<void> {
    const text = jsonText(template);
    if (Buffer.byteLength(text) > API_REQUEST_FILE_MAX_BYTES) {
      throw new UserFacingError('The request is too large to save.');
    }
    await writeFileAtomic(join(folder, slug + API_REQUEST_FILE_SUFFIX), text);
  }

  private async readRequestFile(
    folder: string,
    slug: string,
  ): Promise<{ ok: true; template: ApiRequestTemplate } | { ok: false; reason: string }> {
    const outcome = await readInFolder(
      folder,
      slug + API_REQUEST_FILE_SUFFIX,
      API_REQUEST_FILE_MAX_BYTES,
    );
    if (outcome.kind === 'absent') return { ok: false, reason: 'The file does not exist' };
    if (outcome.kind === 'refused') return { ok: false, reason: outcome.reason };
    const json = parseJson(outcome.text);
    if (json === undefined) return { ok: false, reason: 'Not JSON' };
    const parsed = apiRequestFileSchema.safeParse(json);
    if (!parsed.success) return { ok: false, reason: 'Not a version 1 request file' };
    return { ok: true, template: parsed.data };
  }

  /** Slugs of the request files in the folder, lower-cased so case-only twins collide. */
  private async slugs(folder: string): Promise<Set<string>> {
    const names = await readdir(folder);
    return new Set(
      names
        .filter((name) => name.toLowerCase().endsWith(API_REQUEST_FILE_SUFFIX))
        .map((name) => name.slice(0, -API_REQUEST_FILE_SUFFIX.length).toLowerCase()),
    );
  }

  private async readManifest(folder: string): Promise<ApiCollectionManifest | null> {
    const outcome = await readInFolder(folder, API_COLLECTION_MANIFEST, API_REQUEST_FILE_MAX_BYTES);
    if (outcome.kind !== 'text') return null;
    const parsed = apiCollectionManifestSchema.safeParse(parseJson(outcome.text));
    return parsed.success ? parsed.data : null;
  }

  private async requireManifest(
    folder: string,
    collectionId: string,
  ): Promise<ApiCollectionManifest> {
    const manifest = await this.readManifest(folder);
    if (manifest?.id !== collectionId) {
      throw new UserFacingError('The collection folder cannot be read. Open it again.');
    }
    return manifest;
  }

  /** The folder of an available collection. */
  private async folder(collectionId: string): Promise<string> {
    const entry = this.entry(collectionId);
    await this.requireManifest(entry.path, collectionId);
    return entry.path;
  }

  private entry(collectionId: string): Known {
    const entry = this.load().find((known) => known.id === collectionId);
    if (!entry) throw new UserFacingError('Unknown collection');
    return entry;
  }

  private async remember(entry: Known): Promise<void> {
    const next = [entry, ...this.load().filter((known) => known.id !== entry.id)].slice(
      0,
      LIST_MAX,
    );
    await this.saveList(next);
  }

  private load(): Known[] {
    if (this.known) return this.known;
    const text = readTextOrNull(this.listFile);
    const parsed = text === null ? null : listSchema.safeParse(parseJson(text));
    if (parsed && !parsed.success) console.error('apiclient: the collections list is damaged');
    this.known = parsed?.success ? parsed.data.collections : [];
    return this.known;
  }

  private async saveList(list: Known[]): Promise<void> {
    await writeFileAtomic(this.listFile, jsonText({ version: 1, collections: list }), 0o600);
    this.known = list;
  }
}
