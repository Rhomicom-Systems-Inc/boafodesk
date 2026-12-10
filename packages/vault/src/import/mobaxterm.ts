import {
  assertInputSize,
  EntryCollector,
  ImportFormatError,
  joinFolder,
  parsePort,
  type ParseResult,
} from './common';

/** Session type numbers in a MobaXterm bookmark line. */
const TYPE_NAMES: Readonly<Record<string, string>> = {
  '1': 'Telnet',
  '2': 'Rsh',
  '3': 'Xdmcp',
  '4': 'RDP',
  '5': 'VNC',
  '8': 'serial',
  '9': 'file',
  '10': 'shell',
  '11': 'browser',
  '12': 'Mosh',
  '13': 'AWS S3',
  '14': 'WSL',
};

/** "#<icon>#<type>%<fields>" */
const SESSION_VALUE = /^#\d+#(\d+)%(.*)$/s;

/** Reads MobaXterm.ini. Passwords are encrypted there, so none are imported. */
export function parseMobaXterm(text: string): ParseResult {
  assertInputSize(text);
  const collector = new EntryCollector();
  const encryptedPasswordKeys = new Set<string>();

  interface Line {
    name: string;
    value: string;
    folder: string;
  }
  const sessions: Line[] = [];
  let section = '';
  // MobaXterm writes SubRep before the sessions of its section.
  let folder = '';
  let inBookmarks = false;
  let sawBookmarks = false;

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '') continue;
    const header = /^\[(.*)\]$/.exec(line);
    if (header) {
      section = header[1]!;
      inBookmarks = /^Bookmarks(_\d+)?$/i.test(section);
      sawBookmarks ||= inBookmarks;
      folder = '';
      continue;
    }
    const separator = line.indexOf('=');
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    const value = line.slice(separator + 1);
    if (/^Passwords$/i.test(section)) {
      encryptedPasswordKeys.add(key.toLowerCase());
    } else if (inBookmarks) {
      if (key === 'SubRep') folder = joinFolder(value.split('\\'));
      else if (SESSION_VALUE.test(value)) sessions.push({ name: key, value, folder });
    }
  }

  if (!sawBookmarks) throw new ImportFormatError('The file is not a MobaXterm.ini file.');

  for (const session of sessions) {
    if (collector.stop()) break;
    const match = SESSION_VALUE.exec(session.value);
    if (!match) continue;
    const [, type = '', rest = ''] = match;
    const fields = rest.split('%');
    let kind: 'ssh' | 'ftp';
    if (type === '0' || type === '7') kind = 'ssh';
    else if (type === '6') kind = 'ftp';
    else {
      collector.skip(
        session.name,
        `The ${TYPE_NAMES[type] ?? `type ${type}`} session type is not supported.`,
      );
      continue;
    }
    const host = (fields[0] ?? '').trim();
    if (host === '') {
      collector.skip(session.name, 'The session has no host.');
      continue;
    }
    const port = parsePort(fields[1]);
    if (port === null) {
      collector.skip(session.name, 'The port is not valid.');
      continue;
    }
    const user = (fields[2] ?? '').trim();
    const username = user === '' || user === '<default>' ? undefined : user;
    collector.add({
      kind,
      name: session.name,
      folder: session.folder,
      host,
      port: port ?? (kind === 'ssh' ? 22 : 21),
      ...(username !== undefined && { username }),
      ...(kind === 'ftp' && { security: 'none' as const }),
    });
    const hasPassword =
      (username !== undefined && encryptedPasswordKeys.has(`${username}@${host}`.toLowerCase())) ||
      encryptedPasswordKeys.has(host.toLowerCase());
    if (hasPassword) {
      collector.skip(
        session.name,
        "Imported without its password, which is encrypted by MobaXterm and can't be read.",
      );
    }
  }
  return collector.result();
}
