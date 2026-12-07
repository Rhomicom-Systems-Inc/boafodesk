import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { matchPatternList } from './patterns';
import type { HostKeyCheck, KnownHosts, KnownHostsSource } from './types';

/** OpenSSH's hashed-host prefix: |1|base64(salt)|base64(HMAC-SHA1(salt, host)). */
const HASH_MAGIC = '|1|';
const SHA1_LENGTH = 20;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

type Marker = 'revoked' | 'cert-authority' | null;

interface Entry {
  readonly file: string;
  readonly line: number;
  readonly marker: Marker;
  /** The host field as written: a pattern list or one hashed name. */
  readonly hosts: string;
  /** Key type read from inside the blob. */
  readonly keyType: string;
  readonly key: Buffer;
}

/**
 * Parses known_hosts files. Blank lines, comments and malformed lines are
 * skipped. A line is malformed if it has fewer than three fields, an unknown
 * "@" marker, a key that is not base64, or a key whose embedded type differs
 * from the type field.
 *
 * check() works in this order:
 * 1. A @revoked line holding the same key revokes it for every host, whatever
 *    that line's host field says.
 * 2. Plain lines whose host field matches decide the rest. The same key means
 *    "match". Otherwise any key of the same type, or failing that any entry
 *    at all, means "changed". No entry means "unknown".
 * @cert-authority lines are never used to accept a key: accepting a host
 * certificate needs its CA signature, principals and validity checked, which
 * this module does not do. They also never count as an entry for a plain key.
 */
export function parseKnownHosts(sources: readonly KnownHostsSource[]): KnownHosts {
  const entries: Entry[] = [];
  for (const source of sources) {
    const lines = source.text.split('\n');
    lines.forEach((text, index) => {
      const entry = parseEntry(text, source.path, index + 1);
      if (entry !== null) entries.push(entry);
    });
  }
  return {
    check(host: string, port: number, keyType: string, key: Uint8Array): HostKeyCheck {
      const blob = Buffer.from(key);
      const type = blobKeyType(blob) ?? keyType;

      const revoked = entries.find((entry) => entry.marker === 'revoked' && entry.key.equals(blob));
      if (revoked !== undefined) {
        return {
          result: 'revoked',
          file: revoked.file,
          line: revoked.line,
          knownFingerprint: fingerprint(revoked.key),
        };
      }

      const name = lookupName(host, port);
      const known = entries.filter(
        (entry) => entry.marker === null && hostFieldMatches(entry.hosts, name),
      );
      if (known.some((entry) => entry.keyType === type && entry.key.equals(blob))) {
        return { result: 'match' };
      }
      const sameType = known.find((entry) => entry.keyType === type);
      if (sameType !== undefined) {
        return {
          result: 'changed',
          file: sameType.file,
          line: sameType.line,
          knownFingerprint: fingerprint(sameType.key),
        };
      }
      const other = known[0];
      if (other !== undefined) {
        return { result: 'changed', file: other.file, line: other.line, knownFingerprint: null };
      }
      return { result: 'unknown' };
    },
  };
}

/** "SHA256:" plus unpadded base64 of the key blob's SHA-256, as OpenSSH prints it. */
export function fingerprint(key: Uint8Array): string {
  const digest = createHash('sha256').update(key).digest('base64');
  return `SHA256:${digest.replace(/=+$/, '')}`;
}

/** A known_hosts line for a new key, host hashed, "[host]:port" when port is not 22. Ends with "\n". */
export function formatKnownHostsLine(
  host: string,
  port: number,
  keyType: string,
  key: Uint8Array,
): string {
  const blob = Buffer.from(key);
  const salt = randomBytes(SHA1_LENGTH);
  const hash = hashHost(salt, lookupName(host, port));
  const type = blobKeyType(blob) ?? keyType;
  return `${HASH_MAGIC}${salt.toString('base64')}|${hash.toString('base64')} ${type} ${blob.toString('base64')}\n`;
}

/**
 * Removes every line for host and port, hashed or not. A plain line goes
 * when its host list names the host exactly, as `ssh-keygen -R` does.
 * Wildcard patterns, @revoked and @cert-authority lines stay. Every other
 * line, line endings included, is left byte for byte.
 */
export function removeKnownHost(
  text: string,
  host: string,
  port: number,
): { text: string; removed: number } {
  const name = lookupName(host, port);
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  let removed = 0;
  const kept = lines.filter((line) => {
    const fields = splitFields(line.replace(/\r?\n$/, ''));
    const hosts = fields[0];
    if (hosts === undefined || hosts.startsWith('#') || hosts.startsWith('@')) return true;
    const names = hosts.startsWith(HASH_MAGIC)
      ? hashedMatches(hosts, name)
      : hosts.split(',').some((pattern) => pattern.toLowerCase() === name);
    if (names) removed++;
    return !names;
  });
  return { text: kept.join(''), removed };
}

/** The name known_hosts stores: the host, or "[host]:port" when the port is not 22. */
function lookupName(host: string, port: number): string {
  const lower = host.toLowerCase();
  return port === 22 ? lower : `[${lower}]:${port}`;
}

function parseEntry(text: string, file: string, line: number): Entry | null {
  const fields = splitFields(text.replace(/\r$/, ''));
  if (fields.length === 0 || (fields[0] as string).startsWith('#')) return null;
  let marker: Marker = null;
  if ((fields[0] as string).startsWith('@')) {
    const name = (fields.shift() as string).toLowerCase();
    if (name === '@revoked') marker = 'revoked';
    else if (name === '@cert-authority') marker = 'cert-authority';
    else return null;
  }
  const [hosts, type, encoded] = fields;
  if (hosts === undefined || type === undefined || encoded === undefined) return null;
  if (!BASE64.test(encoded)) return null;
  const key = Buffer.from(encoded, 'base64');
  const keyType = blobKeyType(key);
  if (keyType === null || keyType !== type) return null;
  if (hosts.startsWith(HASH_MAGIC) && parseHashed(hosts) === null) return null;
  return { file, line, marker, hosts, keyType, key };
}

function splitFields(text: string): string[] {
  return text.split(/[ \t]+/).filter((field) => field !== '');
}

function hostFieldMatches(hosts: string, name: string): boolean {
  if (hosts.startsWith(HASH_MAGIC)) return hashedMatches(hosts, name);
  return matchPatternList(name, hosts, true);
}

function parseHashed(field: string): { salt: Buffer; hash: Buffer } | null {
  const parts = field.slice(HASH_MAGIC.length).split('|');
  if (parts.length !== 2) return null;
  const [salt, hash] = parts as [string, string];
  if (!BASE64.test(salt) || !BASE64.test(hash)) return null;
  const saltBytes = Buffer.from(salt, 'base64');
  const hashBytes = Buffer.from(hash, 'base64');
  if (saltBytes.length !== SHA1_LENGTH || hashBytes.length !== SHA1_LENGTH) return null;
  return { salt: saltBytes, hash: hashBytes };
}

function hashedMatches(field: string, name: string): boolean {
  const parsed = parseHashed(field);
  return parsed !== null && timingSafeEqual(hashHost(parsed.salt, name), parsed.hash);
}

function hashHost(salt: Buffer, name: string): Buffer {
  return createHmac('sha1', salt).update(name).digest();
}

/** The key type string at the start of an SSH public key blob, or null if the blob is malformed. */
function blobKeyType(blob: Buffer): string | null {
  if (blob.length < 4) return null;
  const length = blob.readUInt32BE(0);
  if (length === 0 || length > 64 || 4 + length > blob.length) return null;
  const type = blob.subarray(4, 4 + length).toString('latin1');
  return /^[\x21-\x7e]+$/.test(type) ? type : null;
}
