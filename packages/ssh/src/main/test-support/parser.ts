import { createHash } from 'node:crypto';
import * as config from '../../config';
import type { HostKeyCheck, KnownHostsSource, ResolvedHost } from '../../config';
import type { SshParser } from '../parser';

function hostField(host: string, port: number): string {
  return port === 22 ? host : `[${host}]:${port}`;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

/**
 * A stand-in for the config parsers while they are not implemented. It reads
 * plain known_hosts lines ("host keytype base64", "[host]:port" for other
 * ports) and resolves every alias to itself.
 */
export const fakeParser: SshParser = {
  resolveHost(alias): ResolvedHost {
    return {
      alias,
      hostName: alias,
      port: 22,
      user: undefined,
      identityFiles: [],
      identitiesOnly: false,
      identityAgent: undefined,
      proxyJump: [],
      proxyCommand: undefined,
      userKnownHostsFiles: [],
      strictHostKeyChecking: undefined,
      serverAliveInterval: undefined,
      localForwards: [],
      remoteForwards: [],
      dynamicForwards: [],
    };
  },
  importProfiles() {
    return { profiles: [], skipped: [] };
  },
  parseKnownHosts(sources: readonly KnownHostsSource[]) {
    const entries: { file: string; line: number; host: string; keyType: string; key: Buffer }[] =
      [];
    for (const source of sources) {
      source.text.split('\n').forEach((text, index) => {
        const [host, keyType, base64] = text.trim().split(/\s+/);
        if (!host || !keyType || !base64 || host.startsWith('#')) return;
        entries.push({
          file: source.path,
          line: index + 1,
          host,
          keyType,
          key: Buffer.from(base64, 'base64'),
        });
      });
    }
    return {
      check(host, port, keyType, key): HostKeyCheck {
        const mine = entries.filter((e) => e.host === hostField(host, port));
        if (mine.some((e) => e.keyType === keyType && sameBytes(e.key, key)))
          return { result: 'match' };
        const other = mine.find((e) => e.keyType === keyType) ?? mine[0];
        if (!other) return { result: 'unknown' };
        return {
          result: 'changed',
          file: other.file,
          line: other.line,
          knownFingerprint: other.keyType === keyType ? fakeParser.fingerprint(other.key) : null,
        };
      },
    };
  },
  fingerprint(key) {
    return `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}`;
  },
  formatKnownHostsLine(host, port, keyType, key) {
    return `${hostField(host, port)} ${keyType} ${Buffer.from(key).toString('base64')}\n`;
  },
  removeKnownHost(text, host, port) {
    const field = hostField(host, port);
    const lines = text.split('\n');
    const kept = lines.filter((line) => line.trim().split(/\s+/)[0] !== field);
    return { text: kept.join('\n'), removed: lines.length - kept.length };
  },
};

/** The real known_hosts parser once it is implemented, else the stand-in. */
export function knownHostsParser(): SshParser {
  try {
    config.fingerprint(new Uint8Array([0]));
  } catch (error) {
    if (error instanceof Error && error.message === 'Not implemented') return fakeParser;
    throw error;
  }
  return {
    ...fakeParser,
    parseKnownHosts: config.parseKnownHosts,
    fingerprint: config.fingerprint,
    formatKnownHostsLine: config.formatKnownHostsLine,
    removeKnownHost: config.removeKnownHost,
  };
}
