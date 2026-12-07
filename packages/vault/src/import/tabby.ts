import { parseDocument } from 'yaml';
import {
  assertInputSize,
  EntryCollector,
  ImportFormatError,
  joinFolder,
  parsePort,
  type ImportedJumpHost,
  type ParseResult,
} from './common';

type Fields = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') return String(value);
  return '';
}

/** Reads Tabby's config.yaml. Passwords live in the OS keychain, so none are imported. */
export function parseTabby(source: string): ParseResult {
  assertInputSize(source);
  // Core schema: no timestamps, binary or custom tags. toJS below limits aliases, which stops alias bombs.
  const document = parseDocument(source, { schema: 'core' });
  const problem = document.errors[0];
  if (problem !== undefined) {
    const line = problem.linePos?.[0].line;
    throw new ImportFormatError(
      `The file is not valid YAML (${problem.code}${line === undefined ? '' : ` at line ${line}`}).`,
    );
  }
  const config: unknown = document.toJS({ maxAliasCount: 10 });
  const collector = new EntryCollector();
  if (!isRecord(config)) throw new ImportFormatError('The file is not a Tabby config.');
  const profiles = Array.isArray(config.profiles) ? config.profiles.filter(isRecord) : [];

  const groupNames = new Map<string, string>();
  if (Array.isArray(config.groups)) {
    for (const group of config.groups.filter(isRecord)) {
      const id = text(group.id);
      if (id !== '') groupNames.set(id, text(group.name));
    }
  }
  const byId = new Map<string, Fields>();
  for (const profile of profiles) {
    const id = text(profile.id);
    if (id !== '') byId.set(id, profile);
  }

  for (const profile of profiles) {
    if (collector.stop()) break;
    const type = text(profile.type);
    // Tabby lists its own shells as profiles too. They are not sessions.
    if (profile.isBuiltin === true || type === 'local') continue;
    const name = text(profile.name) || text(profile.id) || '(unnamed)';
    if (type !== 'ssh') {
      collector.skip(name, `The ${type || 'unknown'} profile type is not supported.`);
      continue;
    }
    const options = isRecord(profile.options) ? profile.options : {};
    const host = text(options.host);
    if (host === '') {
      collector.skip(name, 'The profile has no host.');
      continue;
    }
    const port = parsePort(text(options.port));
    if (port === null) {
      collector.skip(name, 'The port is not valid.');
      continue;
    }

    let jumpHost: ImportedJumpHost | undefined;
    const jumpId = text(options.jumpHost);
    if (jumpId !== '') {
      const jump = byId.get(jumpId);
      const jumpOptions = jump !== undefined && isRecord(jump.options) ? jump.options : {};
      const jumpHostName = text(jumpOptions.host);
      const jumpPort = parsePort(text(jumpOptions.port));
      if (jumpHostName === '' || jumpPort === null) {
        collector.skip(name, 'Imported without its jump host, which was not found.');
      } else {
        const jumpUser = text(jumpOptions.user);
        jumpHost = {
          host: jumpHostName,
          port: jumpPort ?? 22,
          ...(jumpUser !== '' && { username: jumpUser }),
        };
      }
    }

    const group = text(profile.group);
    const folder = group === '' ? '' : joinFolder([groupNames.get(group) ?? group]);
    const user = text(options.user);
    const keys = Array.isArray(options.privateKeys) ? options.privateKeys : [];
    const identityFile = keys.map(text).find((key) => key !== '');
    collector.add({
      kind: 'ssh',
      name,
      folder,
      host,
      port: port ?? 22,
      ...(user !== '' && { username: user }),
      ...(identityFile !== undefined && { identityFile }),
      ...(jumpHost !== undefined && { jumpHost }),
    });
  }
  return collector.result();
}
