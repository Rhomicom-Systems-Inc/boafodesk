import {
  assertInputSize,
  EntryCollector,
  MAX_ENTRIES,
  parsePort,
  type ParseResult,
} from './common';

/** The registry key that holds PuTTY's saved sessions on Windows. */
export const PUTTY_REGISTRY_KEY = 'HKCU\\Software\\SimonTatham\\PuTTY\\Sessions';

/** One saved session: its URL-encoded name and its settings. */
export interface PuttySession {
  /** As stored, still URL-encoded. */
  rawName: string;
  fields: ReadonlyMap<string, string>;
}

/** Session files on disk are tiny. A larger one is not a session. */
export const MAX_SESSION_FILE_BYTES = 256 * 1024;

/** PuTTY encodes every character outside a small safe set as %XX. */
export function decodePuttyName(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** Reads the key=value text of one file in ~/.putty/sessions. */
export function parsePuttySessionFile(rawName: string, text: string): PuttySession {
  assertInputSize(text);
  const fields = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const separator = line.indexOf('=');
    if (separator <= 0) continue;
    fields.set(line.slice(0, separator).trim(), line.slice(separator + 1));
  }
  return { rawName, fields };
}

/**
 * Reads the output of `reg query <key> /s`. Each session is a key line
 * followed by indented "name  type  data" lines, with a blank line between keys.
 */
export function parsePuttyRegistryOutput(output: string): PuttySession[] {
  assertInputSize(output);
  const sessions: PuttySession[] = [];
  let current: PuttySession | null = null;
  for (const line of output.split(/\r?\n/)) {
    if (/^HKEY_/i.test(line)) {
      const marker = line.search(/\\Sessions\\/i);
      // The line for the Sessions key itself has no session name.
      current = null;
      if (marker >= 0) {
        const rawName = line.slice(marker + '\\Sessions\\'.length).trim();
        // Anything below a session key is not a setting of that session.
        if (rawName !== '' && !rawName.includes('\\')) {
          current = { rawName, fields: new Map() };
          sessions.push(current);
          if (sessions.length >= MAX_ENTRIES + 1) break;
        }
      }
      continue;
    }
    if (current === null) continue;
    const match = /^\s+(\S+)\s+(REG_[A-Z_]+)(?:\s+(.*))?$/.exec(line);
    if (!match) continue;
    const [, name, type, data = ''] = match;
    const value =
      type === 'REG_DWORD' && /^0x[0-9a-f]+$/i.test(data.trim())
        ? String(Number.parseInt(data.trim(), 16))
        : data;
    (current.fields as Map<string, string>).set(name!, value);
  }
  return sessions;
}

/** Turns saved sessions into importable entries. PuTTY keeps no passwords, so none are read. */
export function puttySessionsToEntries(sessions: readonly PuttySession[]): ParseResult {
  const collector = new EntryCollector();
  for (const session of sessions) {
    if (collector.stop()) break;
    const name = decodePuttyName(session.rawName);
    // PuTTY's template for new sessions, not a server.
    if (name === 'Default Settings') continue;
    const get = (key: string): string => (session.fields.get(key) ?? '').trim();

    const protocol = get('Protocol').toLowerCase() || 'ssh';
    if (protocol !== 'ssh') {
      collector.skip(name, `The ${protocol} protocol is not supported.`);
      continue;
    }
    const proxyMethod = get('ProxyMethod');
    if (proxyMethod !== '' && proxyMethod !== '0') {
      collector.skip(name, 'The session uses a proxy, which is not supported.');
      continue;
    }

    let host = get('HostName');
    let username = get('UserName');
    // PuTTY accepts "user@host" in the host box.
    const at = host.lastIndexOf('@');
    if (at >= 0) {
      if (username === '') username = host.slice(0, at);
      host = host.slice(at + 1);
    }
    if (host === '') {
      collector.skip(name, 'The session has no host.');
      continue;
    }
    const port = parsePort(get('PortNumber'));
    if (port === null) {
      collector.skip(name, 'The port is not valid.');
      continue;
    }
    const keyFile = get('PublicKeyFile');
    collector.add({
      kind: 'ssh',
      name,
      folder: '',
      host,
      port: port ?? 22,
      ...(username !== '' && { username }),
      ...(keyFile !== '' && { identityFile: keyFile }),
    });
  }
  return collector.result();
}
