import { posix, win32 } from 'node:path';
import type { ImportResult, ImportSource, IpcSender } from '@kentedesk/contracts';
import {
  assertInputSize,
  decodeText,
  ImportFormatError,
  MAX_ENTRIES,
  MAX_INPUT_BYTES,
  type ParseResult,
} from './common';
import { parseFileZilla } from './filezilla';
import { defaultLocations, type Environment, type SourceLocation } from './locations';
import { parseMobaXterm } from './mobaxterm';
import {
  MAX_SESSION_FILE_BYTES,
  decodePuttyName,
  parsePuttyRegistryOutput,
  parsePuttySessionFile,
  puttySessionsToEntries,
  PUTTY_REGISTRY_KEY,
  type PuttySession,
} from './putty';
import { saveEntries, type SaveDeps } from './save';
import { parseTabby } from './tabby';

export interface ImporterDeps extends Environment {
  /** Looked up per request, because other packages provide the writers. */
  writers(): Pick<SaveDeps, 'sshProfiles' | 'transferSites'>;
  newId(): string;
  /** Rejects with an ENOENT error when the file is missing, and with ImportFormatError when it is too big. */
  readFile(path: string, maxBytes: number): Promise<Uint8Array>;
  /** File names in a folder. */
  listDir(path: string): Promise<string[]>;
  pathKind(path: string): Promise<'file' | 'dir' | null>;
  /** Output of `reg query` for PuTTY's sessions key. */
  queryPuttyRegistry(): Promise<string>;
  /** Opens a file dialog attached to the sender's window. Null when cancelled. */
  pickPath(source: ImportSource, sender: IpcSender): Promise<string | null>;
}

export interface DetectedSource {
  source: ImportSource;
  location: string;
  entries: number;
}

const SOURCES: readonly ImportSource[] = ['filezilla', 'putty', 'mobaxterm', 'tabby'];
const SOURCE_LABELS: Record<ImportSource, string> = {
  filezilla: 'FileZilla',
  putty: 'PuTTY',
  mobaxterm: 'MobaXterm',
  tabby: 'Tabby',
};

function locationLabel(location: SourceLocation): string {
  return location.kind === 'registry' ? PUTTY_REGISTRY_KEY : location.path;
}

async function readText(deps: ImporterDeps, path: string): Promise<string> {
  const text = decodeText(await deps.readFile(path, MAX_INPUT_BYTES));
  assertInputSize(text);
  return text;
}

/** PuTTY sessions in a folder, or one session file. */
async function loadPuttyPath(deps: ImporterDeps, path: string): Promise<ParseResult> {
  const join = deps.platform === 'win32' ? win32.join : posix.join;
  const sessions: PuttySession[] = [];
  const unreadable: ParseResult['skipped'] = [];
  const kind = await deps.pathKind(path);
  if (kind === 'file') {
    const name = path.split(/[\\/]/).pop() ?? path;
    const data = await deps.readFile(path, MAX_SESSION_FILE_BYTES);
    sessions.push(parsePuttySessionFile(name, decodeText(data)));
  } else if (kind === 'dir') {
    const names = (await deps.listDir(path)).filter((name) => !name.startsWith('.'));
    let budget = MAX_INPUT_BYTES;
    for (const name of names.slice(0, MAX_ENTRIES)) {
      const file = join(path, name);
      try {
        if ((await deps.pathKind(file)) !== 'file') continue;
        const data = await deps.readFile(file, MAX_SESSION_FILE_BYTES);
        budget -= data.byteLength;
        if (budget < 0) {
          unreadable.push({ name: '(the rest of the folder)', reason: 'The folder is too large.' });
          break;
        }
        sessions.push(parsePuttySessionFile(name, decodeText(data)));
      } catch (error) {
        unreadable.push({
          name: decodePuttyName(name),
          reason: error instanceof Error ? error.message : 'The file could not be read.',
        });
      }
    }
  } else {
    throw new ImportFormatError('The file or folder does not exist.');
  }
  const result = puttySessionsToEntries(sessions);
  return { entries: result.entries, skipped: [...result.skipped, ...unreadable] };
}

async function load(
  deps: ImporterDeps,
  source: ImportSource,
  location: SourceLocation,
): Promise<ParseResult> {
  if (location.kind === 'registry') {
    return puttySessionsToEntries(parsePuttyRegistryOutput(await deps.queryPuttyRegistry()));
  }
  switch (source) {
    case 'putty':
      return loadPuttyPath(deps, location.path);
    case 'filezilla':
      return parseFileZilla(await readText(deps, location.path));
    case 'mobaxterm':
      return parseMobaXterm(await readText(deps, location.path));
    case 'tabby':
      return parseTabby(await readText(deps, location.path));
  }
}

async function exists(deps: ImporterDeps, location: SourceLocation): Promise<boolean> {
  if (location.kind === 'registry') return true;
  try {
    return (await deps.pathKind(location.path)) !== null;
  } catch {
    return false;
  }
}

/** Looks in each format's default places. A file that cannot be read or parsed is left out. */
export async function detectSources(deps: ImporterDeps): Promise<DetectedSource[]> {
  const found: DetectedSource[] = [];
  for (const source of SOURCES) {
    for (const location of defaultLocations(source, deps)) {
      try {
        if (!(await exists(deps, location))) continue;
        const { entries } = await load(deps, source, location);
        if (entries.length === 0) continue;
        found.push({ source, location: locationLabel(location), entries: entries.length });
        break;
      } catch {
        // One unreadable or malformed file must not hide the other formats.
        continue;
      }
    }
  }
  return found;
}

/**
 * Imports one source. Returns null when the user cancelled the file dialog.
 * Throws an error with a message to show when the file cannot be read.
 */
export async function runImport(
  deps: ImporterDeps,
  request: { source: ImportSource; file: 'default' | 'pick' },
  sender: IpcSender,
): Promise<ImportResult | null> {
  const label = SOURCE_LABELS[request.source];
  let location: SourceLocation | undefined;
  if (request.file === 'pick') {
    const path = await deps.pickPath(request.source, sender);
    if (path === null) return null;
    location = { kind: 'path', path };
  } else {
    for (const candidate of defaultLocations(request.source, deps)) {
      if (await exists(deps, candidate)) {
        location = candidate;
        break;
      }
    }
    if (location === undefined) {
      throw new ImportFormatError(`No ${label} file was found. Choose one instead.`);
    }
  }

  let parsed: ParseResult;
  try {
    parsed = await load(deps, request.source, location);
  } catch (error) {
    if (error instanceof ImportFormatError) {
      throw new ImportFormatError(`${label}: ${error.message}`);
    }
    const code = (error as NodeJS.ErrnoException).code;
    throw new ImportFormatError(`${label}: the file could not be read${code ? ` (${code})` : ''}.`);
  }
  return saveEntries({ ...deps.writers(), newId: deps.newId }, parsed);
}
