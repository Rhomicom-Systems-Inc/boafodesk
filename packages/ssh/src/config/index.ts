import type { JumpHost, SshProfile } from '@kentedesk/contracts';

/**
 * Parsers for OpenSSH's client config and known_hosts files. ssh2 has
 * neither, so these decide which settings and host keys apply. Pure
 * functions: callers read the files and pass the text in.
 */

/** Reads a file for Include. Returns null if it does not exist. */
export type ReadConfigFile = (path: string) => string | null;
/** Expands a glob for Include, returning absolute paths sorted by name. */
export type ExpandGlob = (pattern: string) => string[];

export interface ConfigContext {
  readonly homedir: string;
  /** Local user name, for %u and Match localuser. */
  readonly localUser: string;
  /** Local host name, for %l and Match host checks. */
  readonly localHost: string;
  readonly readFile: ReadConfigFile;
  readonly expandGlob: ExpandGlob;
}

/** Settings that apply to one host after every matching Host and Match block. */
export interface ResolvedHost {
  /** The name the user typed. */
  readonly alias: string;
  readonly hostName: string;
  readonly port: number;
  readonly user: string | undefined;
  /** IdentityFile entries with ~ and %-tokens expanded, in order. */
  readonly identityFiles: readonly string[];
  readonly identitiesOnly: boolean;
  /** "none" or a socket path, from IdentityAgent. undefined means SSH_AUTH_SOCK. */
  readonly identityAgent: string | undefined;
  readonly proxyJump: readonly JumpHost[];
  /** ProxyCommand with %h, %p, %r still in it, or undefined. "none" becomes undefined. */
  readonly proxyCommand: string | undefined;
  readonly userKnownHostsFiles: readonly string[];
  readonly strictHostKeyChecking: 'yes' | 'no' | 'ask' | 'accept-new' | undefined;
  readonly serverAliveInterval: number | undefined;
  readonly localForwards: readonly { bind: string; dest: string }[];
  readonly remoteForwards: readonly { bind: string; dest: string }[];
  readonly dynamicForwards: readonly string[];
}

/**
 * Resolves `alias` against the config at `configPath` (normally ~/.ssh/config),
 * following Include, Host and Match (host, originalhost, user, localuser, all,
 * canonical, final; exec is never run and never matches). First value wins,
 * as in OpenSSH.
 */
export function resolveHost(
  _alias: string,
  _configPath: string,
  _context: ConfigContext,
): ResolvedHost {
  throw new Error('Not implemented');
}

/** Host patterns without wildcards or negation, from every Host line, for import. */
export function listConfigHosts(_configPath: string, _context: ConfigContext): string[] {
  throw new Error('Not implemented');
}

/** Turns config Host entries into profiles. `newId` makes profile ids. */
export function importProfiles(
  _configPath: string,
  _context: ConfigContext,
  _newId: () => string,
): { profiles: SshProfile[]; skipped: { host: string; reason: string }[] } {
  throw new Error('Not implemented');
}

/** One known_hosts file as text. Only Kentedesk's own file is writable. */
export interface KnownHostsSource {
  readonly path: string;
  readonly text: string;
}

export type HostKeyCheck =
  | { readonly result: 'match' }
  | { readonly result: 'unknown' }
  | {
      readonly result: 'changed' | 'revoked';
      readonly file: string;
      /** 1-based. */
      readonly line: number;
      /** Fingerprint of the key on file when its type matches, else null. */
      readonly knownFingerprint: string | null;
    };

export interface KnownHosts {
  /**
   * Checks a server key. Handles hashed hosts (|1|salt|hash), [host]:port for
   * ports other than 22, patterns with * ? and !, @revoked and
   * @cert-authority lines. A @revoked key always fails. A host with a known key
   * of the same type that differs is "changed". A host known only with other
   * key types is "unknown" only if no entry exists for it at all, else "changed".
   */
  check(host: string, port: number, keyType: string, key: Uint8Array): HostKeyCheck;
}

export function parseKnownHosts(_sources: readonly KnownHostsSource[]): KnownHosts {
  throw new Error('Not implemented');
}

/** "SHA256:" plus unpadded base64 of the key blob's SHA-256, as OpenSSH prints it. */
export function fingerprint(_key: Uint8Array): string {
  throw new Error('Not implemented');
}

/** A known_hosts line for a new key, host hashed, "[host]:port" when port is not 22. Ends with "\n". */
export function formatKnownHostsLine(
  _host: string,
  _port: number,
  _keyType: string,
  _key: Uint8Array,
): string {
  throw new Error('Not implemented');
}

/** Removes every line for host and port, hashed or not. */
export function removeKnownHost(
  _text: string,
  _host: string,
  _port: number,
): { text: string; removed: number } {
  throw new Error('Not implemented');
}
