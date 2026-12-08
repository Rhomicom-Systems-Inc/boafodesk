import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { OuiStatus } from '@boafodesk/contracts';
import { writeFileAtomic } from './atomic-write';
import { cleanText } from '../shared/text';

/** The IEEE MA-L (OUI) list. Only fetched after the user agreed to it. */
export const OUI_URL = 'https://standards-oui.ieee.org/oui/oui.csv';
const OUI_HOST = 'standards-oui.ieee.org';
export const OUI_MAX_BYTES = 10 * 1024 * 1024;
const OUI_TIMEOUT_MS = 60_000;
const MAX_REDIRECTS = 3;
/** The real list has some 40,000 rows; anything far beyond is not the list. */
const MAX_ENTRIES = 200_000;
const VENDOR_MAX = 256;

const CSV_FILE = 'oui.csv';
const META_FILE = 'oui.json';

/** Splits CSV text into rows of fields (RFC 4180: quoted fields, doubled quotes, CRLF or LF). */
export function parseCsvRows(text: string, onRow: (fields: string[]) => boolean): void {
  let fields: string[] = [];
  let field = '';
  let quoted = false;
  let index = 0;
  const endRow = (): boolean => {
    fields.push(field);
    field = '';
    const keepGoing = onRow(fields);
    fields = [];
    return keepGoing;
  };
  while (index < text.length) {
    const char = text[index] as string;
    if (quoted) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else quoted = false;
      } else field += char;
    } else if (char === '"' && field === '') quoted = true;
    else if (char === ',') {
      fields.push(field);
      field = '';
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[index + 1] === '\n') index += 1;
      if (!endRow()) return;
    } else field += char;
    index += 1;
  }
  if (field !== '' || fields.length > 0) endRow();
}

/**
 * Reads the IEEE CSV (Registry, Assignment, Organization Name, ...) into a
 * map from the six lowercase hex digits of a prefix to the vendor name.
 */
export function parseOuiCsv(text: string): Map<string, string> {
  const vendors = new Map<string, string>();
  parseCsvRows(text, (fields) => {
    const [registry, assignment, name] = fields;
    if (registry === 'MA-L' && assignment && /^[0-9A-Fa-f]{6}$/.test(assignment) && name) {
      const vendor = cleanText(name, VENDOR_MAX);
      if (vendor !== null) vendors.set(assignment.toLowerCase(), vendor);
    }
    return vendors.size < MAX_ENTRIES;
  });
  return vendors;
}

/** The vendor of a "aa:bb:cc:dd:ee:ff" MAC, or null. */
export const vendorOf = (vendors: ReadonlyMap<string, string>, mac: string): string | null =>
  vendors.get(mac.slice(0, 8).replace(/:/g, '')) ?? null;

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/**
 * Downloads the list over HTTPS from the IEEE host only. Redirects are
 * followed by hand, only to the same host; the body is capped at OUI_MAX_BYTES.
 */
export async function downloadOuiCsv(fetchUrl: Fetch, signal: AbortSignal): Promise<string> {
  let url = new URL(OUI_URL);
  for (let redirects = 0; ; redirects += 1) {
    const response = await fetchUrl(url.href, { redirect: 'manual', signal });
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel();
      if (!location || redirects >= MAX_REDIRECTS)
        throw new Error('The vendor list download was redirected too often');
      const next = new URL(location, url);
      if (next.protocol !== 'https:' || next.hostname !== OUI_HOST) {
        throw new Error('The vendor list download was redirected to another site');
      }
      url = next;
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`The IEEE website answered with status ${response.status}`);
    }
    const length = Number(response.headers.get('content-length') ?? '0');
    if (length > OUI_MAX_BYTES) {
      await response.body?.cancel();
      throw new Error('The vendor list is larger than expected');
    }
    if (!response.body) throw new Error('The IEEE website sent no data');
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > OUI_MAX_BYTES) {
        await reader.cancel();
        throw new Error('The vendor list is larger than expected');
      }
      chunks.push(value);
    }
    return new TextDecoder('utf-8').decode(Buffer.concat(chunks));
  }
}

interface OuiMeta {
  consentedAt: number | null;
  downloadedAt: number | null;
}

export interface OuiDeps {
  /** Folder in user data for the list and its state. Asked on use, after the app set its paths. */
  dir(): string;
  readonly fetch: Fetch;
  readonly now: () => number;
  readonly onStatus: (status: OuiStatus) => void;
}

/** The cached vendor list, the user's consent and downloads. */
export class OuiService {
  private meta: OuiMeta = { consentedAt: null, downloadedAt: null };
  private vendors = new Map<string, string>();
  private loaded: Promise<void> | null = null;
  private downloading: Promise<OuiStatus> | null = null;
  private lastError: string | null = null;

  constructor(private readonly deps: OuiDeps) {}

  /** Reads the cached state and list once. A missing or broken cache counts as none. */
  load(): Promise<void> {
    this.loaded ??= (async () => {
      try {
        const meta = JSON.parse(
          await readFile(join(this.deps.dir(), META_FILE), 'utf8'),
        ) as Partial<OuiMeta>;
        this.meta = {
          consentedAt: typeof meta.consentedAt === 'number' ? meta.consentedAt : null,
          downloadedAt: typeof meta.downloadedAt === 'number' ? meta.downloadedAt : null,
        };
        if (this.meta.downloadedAt !== null) {
          this.vendors = parseOuiCsv(await readFile(join(this.deps.dir(), CSV_FILE), 'utf8'));
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          console.error(
            'netscan: reading the vendor list failed:',
            error instanceof Error ? error.message : error,
          );
        }
        if (this.vendors.size === 0) this.meta.downloadedAt = null;
      }
    })();
    return this.loaded;
  }

  async status(): Promise<OuiStatus> {
    await this.load();
    return this.currentStatus();
  }

  vendor(mac: string | null): string | null {
    return mac === null ? null : vendorOf(this.vendors, mac);
  }

  /** Records consent, then downloads. Concurrent calls share one download. */
  download(): Promise<OuiStatus> {
    this.downloading ??= this.runDownload().finally(() => {
      this.downloading = null;
      this.deps.onStatus(this.currentStatus());
    });
    return this.downloading;
  }

  private currentStatus(): OuiStatus {
    return {
      consented: this.meta.consentedAt !== null,
      downloadedAt: this.meta.downloadedAt,
      entries: this.vendors.size,
      downloading: this.downloading !== null,
      lastError: this.lastError,
    };
  }

  private async runDownload(): Promise<OuiStatus> {
    await this.load();
    await mkdir(this.deps.dir(), { recursive: true });
    this.meta.consentedAt ??= this.deps.now();
    await this.saveMeta();
    this.deps.onStatus({ ...this.currentStatus(), downloading: true });
    try {
      const text = await downloadOuiCsv(this.deps.fetch, AbortSignal.timeout(OUI_TIMEOUT_MS));
      const vendors = parseOuiCsv(text);
      if (vendors.size === 0) throw new Error('The vendor list was not in the expected format');
      await writeFileAtomic(join(this.deps.dir(), CSV_FILE), text);
      this.vendors = vendors;
      this.meta.downloadedAt = this.deps.now();
      await this.saveMeta();
      this.lastError = null;
    } catch (error) {
      const message =
        error instanceof Error && error.name === 'TimeoutError'
          ? 'The vendor list download timed out'
          : error instanceof Error
            ? error.message
            : String(error);
      this.lastError = message.slice(0, 1024);
      console.error('netscan: vendor list download failed:', message);
    }
    return { ...this.currentStatus(), downloading: false };
  }

  private saveMeta(): Promise<void> {
    return writeFileAtomic(join(this.deps.dir(), META_FILE), JSON.stringify(this.meta));
  }
}
