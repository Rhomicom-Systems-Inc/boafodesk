import { DOMParser } from '@xmldom/xmldom';
import {
  assertInputSize,
  EntryCollector,
  ImportFormatError,
  joinFolder,
  parsePort,
  type ParseResult,
} from './common';

const ELEMENT_NODE = 1;
const TEXT_NODE = 3;
const CDATA_NODE = 4;
/** Folders nested deeper than this are left out, so a hostile file cannot exhaust the stack. */
const MAX_DEPTH = 32;

const PROTOCOL_NAMES: Readonly<Record<string, string>> = {
  '2': 'HTTP',
  '5': 'HTTPS',
  '7': 'S3',
  '8': 'Storj',
  '9': 'Google Drive',
  '10': 'Dropbox',
  '11': 'Microsoft OneDrive',
  '12': 'Backblaze B2',
  '13': 'WebDAV',
  '14': 'Box',
  '15': 'Azure',
  '16': 'Swift',
};

type Security = 'none' | 'explicit' | 'implicit';

function elementChildren(node: Node): Element[] {
  const result: Element[] = [];
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === ELEMENT_NODE) result.push(child as Element);
  }
  return result;
}

/** Text directly inside an element, not inside its child elements. A folder's name is stored this way. */
function ownText(node: Node): string {
  let text = '';
  for (let child = node.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === TEXT_NODE || child.nodeType === CDATA_NODE)
      text += child.nodeValue ?? '';
  }
  return text.trim();
}

function childElement(node: Element, name: string): Element | undefined {
  return elementChildren(node).find((child) => child.nodeName === name);
}

function childText(node: Element, name: string): string | undefined {
  const child = childElement(node, name);
  return child === undefined ? undefined : child.textContent.trim();
}

/** Newer versions store the TLS choice for plain "FTP" sites in an extra element. */
function securityFromEncryption(text: string | undefined): Security | null {
  if (text === undefined) return null;
  const value = text.toLowerCase();
  if (value.includes('implicit')) return 'implicit';
  if (value.includes('explicit')) return 'explicit';
  if (value.includes('plain') || value === '') return 'none';
  return null;
}

function parseDocument(text: string): Document {
  // A DOCTYPE can declare entities. FileZilla never writes one, so refuse it outright.
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) {
    throw new ImportFormatError('The file contains a DOCTYPE, which is not allowed.');
  }
  try {
    const parsed = new DOMParser({
      onError(level, message) {
        if (level !== 'warning') throw new Error(message);
      },
    }).parseFromString(text, 'text/xml');
    // xmldom's types declare their own Document. It has the same shape as the DOM one.
    return parsed as unknown as Document;
  } catch (error) {
    const reason = error instanceof Error ? error.message.split('\n')[0] : 'unknown error';
    throw new ImportFormatError(`The file is not valid XML: ${reason}`);
  }
}

/** Reads FileZilla's sitemanager.xml. */
export function parseFileZilla(text: string): ParseResult {
  assertInputSize(text);
  const root = parseDocument(text).documentElement;
  const collector = new EntryCollector();
  if (root.nodeName !== 'FileZilla3') {
    throw new ImportFormatError('The file is not a FileZilla site manager file.');
  }
  const servers = childElement(root, 'Servers');
  if (servers === undefined) return collector.result();

  const walk = (container: Element, path: readonly string[], depth: number): void => {
    for (const child of elementChildren(container)) {
      if (collector.stop()) return;
      if (child.nodeName === 'Folder') {
        if (depth >= MAX_DEPTH) {
          collector.skip(ownText(child) || 'Folder', 'Folders are nested too deeply.');
        } else {
          walk(child, [...path, ownText(child)], depth + 1);
        }
      } else if (child.nodeName === 'Server') {
        readServer(child, joinFolder(path), collector);
      }
    }
  };
  walk(servers, [], 0);
  return collector.result();
}

function readServer(server: Element, folder: string, collector: EntryCollector): void {
  const host = childText(server, 'Host') ?? '';
  const name = childText(server, 'Name') || host || '(unnamed)';
  if (host === '') {
    collector.skip(name, 'The site has no host.');
    return;
  }
  const protocol = childText(server, 'Protocol') ?? '0';
  let kind: 'ssh' | 'ftp';
  let security: Security | undefined;
  if (protocol === '1') {
    kind = 'ssh';
  } else if (protocol === '0' || protocol === '3' || protocol === '4' || protocol === '6') {
    kind = 'ftp';
    const fromElement =
      securityFromEncryption(childText(server, 'EncryptionType')) ??
      securityFromEncryption(childText(server, 'Encryption'));
    if (protocol === '3') security = 'implicit';
    else if (protocol === '4') security = 'explicit';
    else if (protocol === '6') security = 'none';
    else security = fromElement ?? 'none';
  } else {
    const label = PROTOCOL_NAMES[protocol] ?? `protocol ${protocol}`;
    collector.skip(name, `${label} is not supported.`);
    return;
  }

  const port = parsePort(childText(server, 'Port'));
  if (port === null) {
    collector.skip(name, 'The port is not valid.');
    return;
  }

  // Logon type 0 is anonymous. Types 2 to 4 ask each time, so no password is stored.
  const logonType = childText(server, 'Logontype') ?? '1';
  const username = logonType === '0' ? undefined : childText(server, 'User') || undefined;

  let password: string | undefined;
  const pass = childElement(server, 'Pass');
  if (pass !== undefined && logonType === '1') {
    const encoding = pass.getAttribute('encoding');
    if (encoding === 'base64') {
      const decoded = Buffer.from(pass.textContent.trim(), 'base64').toString('utf8');
      password = decoded === '' ? undefined : decoded;
    } else if (pass.textContent.trim() !== '') {
      collector.skip(
        name,
        "Imported without its password, which is protected by FileZilla's master password.",
      );
    }
  }

  const keyfile = kind === 'ssh' ? childText(server, 'Keyfile') || undefined : undefined;
  collector.add({
    kind,
    name,
    folder,
    host,
    port: port ?? (security === 'implicit' ? 990 : kind === 'ssh' ? 22 : 21),
    ...(username !== undefined && { username }),
    ...(security !== undefined && { security }),
    ...(password !== undefined && { password }),
    ...(keyfile !== undefined && { identityFile: keyfile }),
  });
}
