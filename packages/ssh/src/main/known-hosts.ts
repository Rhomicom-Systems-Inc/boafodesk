import type { HostKeyMismatch } from '@boafodesk/contracts';
import type { KnownHostsSource } from '../config';
import { readTextOrNull, SerialQueue, writeFileAtomic } from './files';
import type { SshParser } from './parser';

export type HostKeyVerdict =
  | { result: 'match' }
  | { result: 'unknown'; fingerprint: string }
  | { result: 'refused'; mismatch: Omit<HostKeyMismatch, 'hop'> };

/** Errors that make a known_hosts file count as absent, as OpenSSH treats them. */
const UNREADABLE = new Set(['EACCES', 'EPERM', 'EISDIR']);

/**
 * Checks server keys against every known_hosts file and writes accepted keys
 * to Boafodesk's own file. The user's and the system's files are only read.
 */
export class KnownHostsStore {
  private readonly queue = new SerialQueue();

  constructor(
    /** Boafodesk's own known_hosts, the only file ever written. */
    readonly ownFile: string,
    /** Files read for every host, e.g. ~/.ssh/known_hosts and /etc/ssh/ssh_known_hosts. */
    private readonly sharedFiles: readonly string[],
    private readonly parser: SshParser,
  ) {}

  private sources(extraFiles: readonly string[]): KnownHostsSource[] {
    const paths = [...new Set([...this.sharedFiles, ...extraFiles, this.ownFile])];
    const sources: KnownHostsSource[] = [];
    for (const path of paths) {
      let text: string | null;
      try {
        text = readTextOrNull(path);
      } catch (error) {
        if (UNREADABLE.has((error as NodeJS.ErrnoException).code ?? '')) continue;
        throw error;
      }
      if (text !== null) sources.push({ path, text });
    }
    return sources;
  }

  /** Checks one key. Throws if a file cannot be read or parsed; callers must refuse the key then. */
  check(
    host: string,
    port: number,
    keyType: string,
    key: Uint8Array,
    extraFiles: readonly string[] = [],
  ): HostKeyVerdict {
    const known = this.parser.parseKnownHosts(this.sources(extraFiles));
    const fingerprint = this.parser.fingerprint(key);
    const check = known.check(host, port, keyType, key);
    if (check.result === 'match') return { result: 'match' };
    if (check.result === 'unknown') return { result: 'unknown', fingerprint };
    return {
      result: 'refused',
      mismatch: {
        keyType,
        fingerprint,
        knownFingerprint: check.knownFingerprint,
        file: check.file,
        line: check.line,
        reason: check.result,
      },
    };
  }

  /** Appends a key the user accepted to Boafodesk's own file. */
  accept(host: string, port: number, keyType: string, key: Uint8Array): Promise<void> {
    return this.queue.run(async () => {
      const line = this.parser.formatKnownHostsLine(host, port, keyType, key);
      const current = readTextOrNull(this.ownFile) ?? '';
      const separator = current.length > 0 && !current.endsWith('\n') ? '\n' : '';
      await writeFileAtomic(this.ownFile, current + separator + line);
    });
  }

  /** Removes a host from Boafodesk's own file. Returns how many lines went. */
  forget(host: string, port: number): Promise<number> {
    return this.queue.run(async () => {
      const current = readTextOrNull(this.ownFile);
      if (current === null) return 0;
      const { text, removed } = this.parser.removeKnownHost(current, host, port);
      if (removed > 0) await writeFileAtomic(this.ownFile, text);
      return removed;
    });
  }
}
