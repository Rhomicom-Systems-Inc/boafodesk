import { isAbsolute, join } from 'node:path';
import type { JumpHost } from '@boafodesk/contracts';
import { isConcreteHost, matchPattern, matchPatternList } from './patterns';
import type { ConfigContext, ResolvedHost } from './types';

/** OpenSSH refuses Include nesting deeper than this. */
const MAX_INCLUDE_DEPTH = 16;
/** OpenSSH keeps at most this many IdentityFile entries. */
const MAX_IDENTITY_FILES = 100;
/**
 * Used when no IdentityFile is configured, in the order OpenSSH 9 tries
 * them. The security-key variants (id_ecdsa_sk, id_ed25519_sk) are left out
 * because the SSH library cannot use them.
 */
const DEFAULT_IDENTITY_FILES = ['~/.ssh/id_rsa', '~/.ssh/id_ecdsa', '~/.ssh/id_ed25519'];
const DEFAULT_KNOWN_HOSTS_FILES = ['~/.ssh/known_hosts', '~/.ssh/known_hosts2'];

type StrictHostKeyChecking = ResolvedHost['strictHostKeyChecking'];
type Forward = { bind: string; dest: string };

/** One meaningful config line. The keyword is lowercased. */
interface ConfigLine {
  readonly keyword: string;
  readonly args: string[];
  /** The text after the keyword and its separator, untokenized. */
  readonly rest: string;
}

/** Values collected while reading. The first value obtained wins. */
interface Options {
  hostName?: string;
  port?: number;
  user?: string;
  identityFiles: string[];
  identitiesOnly?: boolean;
  identityAgent?: string;
  proxyJump?: JumpHost[] | 'none';
  proxyCommand?: string;
  userKnownHostsFiles?: string[];
  strictHostKeyChecking?: StrictHostKeyChecking;
  serverAliveInterval?: number;
  localForwards: Forward[];
  remoteForwards: Forward[];
  dynamicForwards: string[];
  canonicalizeHostname?: string;
}

interface Run {
  readonly context: ConfigContext;
  readonly alias: string;
  /** What Host lines match against: the alias, or HostName in the final pass. */
  readonly hostForHostLines: string;
  readonly finalPass: boolean;
  readonly options: Options;
  wantFinalPass: boolean;
}

/** The resolved host plus facts importProfiles needs. */
export interface ResolvedHostDetails {
  readonly host: ResolvedHost;
  /** True if IdentityFile was set in the config, false if the defaults were used. */
  readonly identityFilesConfigured: boolean;
}

/**
 * Resolves `alias` against the config at `configPath` (normally ~/.ssh/config),
 * following Include, Host and Match (host, originalhost, user, localuser, all,
 * canonical, final; exec is never run and never matches). First value wins,
 * as in OpenSSH.
 */
export function resolveHost(
  alias: string,
  configPath: string,
  context: ConfigContext,
): ResolvedHost {
  return resolveHostDetails(alias, configPath, context).host;
}

export function resolveHostDetails(
  alias: string,
  configPath: string,
  context: ConfigContext,
): ResolvedHostDetails {
  const options: Options = {
    identityFiles: [],
    localForwards: [],
    remoteForwards: [],
    dynamicForwards: [],
  };
  const first: Run = {
    context,
    alias,
    hostForHostLines: alias.toLowerCase(),
    finalPass: false,
    options,
    wantFinalPass: false,
  };
  readConfigFile(configPath, 0, false, true, [configPath], first);

  // Like ssh, HostName (with %h expanded) becomes the host name for the
  // second pass, where Host lines match against it.
  const hostName = expandTokens(options.hostName ?? alias, { h: alias });
  options.hostName = hostName;

  const canonicalize = options.canonicalizeHostname?.toLowerCase();
  if (first.wantFinalPass || canonicalize === 'yes' || canonicalize === 'always') {
    const final: Run = {
      context,
      alias,
      hostForHostLines: hostName.toLowerCase(),
      finalPass: true,
      options,
      wantFinalPass: false,
    };
    readConfigFile(configPath, 0, false, true, [configPath], final);
  }

  return {
    host: finish(alias, hostName, options, context),
    identityFilesConfigured: options.identityFiles.length > 0,
  };
}

/** Host patterns without wildcards or negation, from every Host line, for import. */
export function listConfigHosts(configPath: string, context: ConfigContext): string[] {
  return collectHostPatterns(configPath, context).concrete;
}

/**
 * Every Host pattern in the config and its includes, in file order and
 * without duplicates (compared case-insensitively), split into single host
 * names and patterns.
 */
export function collectHostPatterns(
  configPath: string,
  context: ConfigContext,
): { concrete: string[]; patterns: string[] } {
  const concrete: string[] = [];
  const patterns: string[] = [];
  const seen = new Set<string>();
  const visit = (path: string, depth: number, stack: readonly string[]): void => {
    const text = context.readFile(path);
    if (text === null) return;
    for (const line of parseConfigText(text)) {
      if (line.keyword === 'host') {
        for (const arg of line.args) {
          const key = arg.toLowerCase();
          if (arg === '' || seen.has(key)) continue;
          seen.add(key);
          (isConcreteHost(arg) ? concrete : patterns).push(arg);
        }
      } else if (line.keyword === 'include' && depth < MAX_INCLUDE_DEPTH) {
        for (const target of includeTargets(line.args, context)) {
          if (!stack.includes(target)) visit(target, depth + 1, [...stack, target]);
        }
      }
    }
  };
  visit(configPath, 0, [configPath]);
  return { concrete, patterns };
}

/**
 * Reads one file of the config. `neverMatch` is set for files included from
 * a block that does not apply: their Host and Match lines never activate, as
 * in OpenSSH. `stack` holds the files being read, to stop include cycles.
 */
function readConfigFile(
  path: string,
  depth: number,
  neverMatch: boolean,
  initiallyActive: boolean,
  stack: readonly string[],
  run: Run,
): void {
  const text = run.context.readFile(path);
  if (text === null) return;
  let active = initiallyActive;
  for (const line of parseConfigText(text)) {
    switch (line.keyword) {
      case 'host':
        active = !neverMatch && hostLineMatches(line.args, run.hostForHostLines);
        break;
      case 'match': {
        const matched = matchLineMatches(line.args, run);
        active = !neverMatch && matched;
        break;
      }
      case 'include':
        if (depth >= MAX_INCLUDE_DEPTH) break;
        for (const target of includeTargets(line.args, run.context)) {
          if (stack.includes(target)) continue;
          readConfigFile(target, depth + 1, neverMatch || !active, active, [...stack, target], run);
        }
        break;
      default:
        if (active) applyOption(line, run.options);
    }
  }
}

/** Splits config text into keyword lines, dropping comments, blanks and lines with unbalanced quotes. */
export function parseConfigText(text: string): ConfigLine[] {
  const lines: ConfigLine[] = [];
  for (const raw of text.split('\n')) {
    const line = parseConfigLine(raw);
    if (line !== null) lines.push(line);
  }
  return lines;
}

function parseConfigLine(raw: string): ConfigLine | null {
  // The keyword ends at whitespace or "=". One "=" may separate it from the value.
  const match = /^[ \t]*([^ \t=]+)[ \t]*(?:=[ \t]*)?(.*)$/.exec(raw.replace(/\r$/, ''));
  if (match === null) return null;
  const keyword = match[1] ?? '';
  if (keyword.startsWith('#')) return null;
  const rest = (match[2] ?? '').replace(/[ \t]+$/, '');
  const args = splitArguments(rest);
  if (args === null) return null;
  return { keyword: keyword.toLowerCase(), args, rest };
}

/**
 * Splits arguments on whitespace. Double or single quotes group words, a
 * backslash escapes a quote, a backslash or (outside quotes) a space, and an
 * unquoted "#" at the start of a word ends the line. Returns null when a
 * quote is not closed.
 */
export function splitArguments(text: string): string[] | null {
  const args: string[] = [];
  let i = 0;
  while (i < text.length) {
    while (i < text.length && isBlank(text[i])) i++;
    if (i >= text.length || text[i] === '#') break;
    let arg = '';
    let quote: string | null = null;
    while (i < text.length) {
      const c = text[i] as string;
      if (quote === null && isBlank(c)) break;
      if (c === '\\') {
        const next = text[i + 1];
        if (next === '"' || next === "'" || next === '\\' || (quote === null && next === ' ')) {
          arg += next;
          i += 2;
          continue;
        }
        arg += c;
        i++;
      } else if (quote !== null) {
        if (c === quote) quote = null;
        else arg += c;
        i++;
      } else if (c === '"' || c === "'") {
        quote = c;
        i++;
      } else {
        arg += c;
        i++;
      }
    }
    if (quote !== null) return null;
    args.push(arg);
  }
  return args;
}

function isBlank(c: string | undefined): boolean {
  return c === ' ' || c === '\t';
}

/** A Host line applies when one pattern matches and no "!" pattern does. Patterns are separated by whitespace. */
function hostLineMatches(patterns: readonly string[], host: string): boolean {
  let matched = false;
  for (const raw of patterns) {
    const negated = raw.startsWith('!');
    const pattern = (negated ? raw.slice(1) : raw).toLowerCase();
    if (pattern === '' || !matchPattern(host, pattern)) continue;
    if (negated) return false;
    matched = true;
  }
  return matched;
}

/**
 * Evaluates the criteria of a Match line. Every criterion must hold.
 * Criteria this module cannot evaluate (exec, which would run a command, and
 * localnetwork, tagged, command, version, sessiontype) make the whole line
 * not match, even when negated, so their settings are never applied by
 * guesswork.
 */
function matchLineMatches(args: readonly string[], run: Run): boolean {
  if (args.length === 0) return false;
  const { options, context } = run;
  const host = run.finalPass
    ? (options.hostName ?? run.alias)
    : options.hostName !== undefined
      ? expandTokens(options.hostName, { h: run.alias })
      : run.alias;
  const user = options.user ?? context.localUser;

  let result = true;
  let usable = true;
  let i = 0;
  while (i < args.length) {
    let attribute = args[i++] as string;
    const negated = attribute.startsWith('!');
    if (negated) attribute = attribute.slice(1);
    attribute = attribute.toLowerCase();

    let matched: boolean;
    if (attribute === 'all') {
      // "all" stands alone, or follows canonical or final.
      const others = args.filter((a) => !/^!?(all|canonical|final)$/i.test(a));
      if (others.length > 0) usable = false;
      matched = true;
    } else if (attribute === 'canonical' || attribute === 'final') {
      if (attribute === 'final' && !negated) run.wantFinalPass = true;
      matched = run.finalPass;
    } else {
      const value = args[i++];
      if (value === undefined) return false;
      switch (attribute) {
        case 'host':
          matched = matchPatternList(host, value, true);
          break;
        case 'originalhost':
          matched = matchPatternList(run.alias, value, true);
          break;
        case 'user':
          matched = matchPatternList(user, value, false);
          break;
        case 'localuser':
          matched = matchPatternList(context.localUser, value, false);
          break;
        default:
          usable = false;
          matched = false;
      }
    }
    if (negated) matched = !matched;
    if (!matched) result = false;
  }
  return usable && result;
}

function applyOption(line: ConfigLine, options: Options): void {
  const [first, second] = line.args;
  if (line.keyword === 'proxycommand') {
    // ProxyCommand takes the rest of the line as written. ProxyJump and
    // ProxyCommand compete: whichever comes first wins.
    if (line.rest !== '' && options.proxyCommand === undefined && options.proxyJump === undefined) {
      options.proxyCommand = line.rest;
    }
    return;
  }
  if (first === undefined) return;
  switch (line.keyword) {
    case 'hostname':
      options.hostName ??= first;
      break;
    case 'port': {
      const port = parsePort(first, 1);
      if (port !== undefined) options.port ??= port;
      break;
    }
    case 'user':
      options.user ??= first;
      break;
    case 'identityfile':
      if (options.identityFiles.length < MAX_IDENTITY_FILES) options.identityFiles.push(first);
      break;
    case 'identitiesonly': {
      const flag = parseFlag(first);
      if (flag !== undefined) options.identitiesOnly ??= flag;
      break;
    }
    case 'identityagent':
      options.identityAgent ??= first;
      break;
    case 'proxyjump': {
      if (options.proxyJump !== undefined || options.proxyCommand !== undefined) break;
      const hops = parseProxyJump(first);
      if (hops !== null) options.proxyJump = hops;
      break;
    }
    case 'userknownhostsfile':
      options.userKnownHostsFiles ??= [...line.args];
      break;
    case 'stricthostkeychecking': {
      const value = parseStrictHostKeyChecking(first);
      if (value !== undefined) options.strictHostKeyChecking ??= value;
      break;
    }
    case 'serveraliveinterval': {
      const seconds = parseTime(first);
      if (seconds !== undefined) options.serverAliveInterval ??= seconds;
      break;
    }
    case 'localforward':
      if (second !== undefined) options.localForwards.push({ bind: first, dest: second });
      break;
    case 'remoteforward':
      // A RemoteForward without a destination is a remote SOCKS proxy, which
      // ResolvedHost cannot describe, so it is left out.
      if (second !== undefined) options.remoteForwards.push({ bind: first, dest: second });
      break;
    case 'dynamicforward':
      options.dynamicForwards.push(first);
      break;
    case 'canonicalizehostname':
      options.canonicalizeHostname ??= first;
      break;
  }
}

function finish(
  alias: string,
  hostName: string,
  options: Options,
  context: ConfigContext,
): ResolvedHost {
  const port = options.port ?? 22;
  const tokens: Record<string, string> = {
    d: context.homedir,
    h: hostName,
    p: String(port),
    r: options.user ?? context.localUser,
    u: context.localUser,
    l: context.localHost,
    L: context.localHost.split('.')[0] ?? context.localHost,
    n: alias,
  };
  const expandPath = (value: string): string =>
    expandTokens(expandTilde(value, context.homedir), tokens);

  const identityFiles = (
    options.identityFiles.length > 0 ? options.identityFiles : DEFAULT_IDENTITY_FILES
  ).map(expandPath);

  const agent = options.identityAgent;
  const identityAgent =
    agent === undefined || agent === 'SSH_AUTH_SOCK'
      ? undefined
      : agent.toLowerCase() === 'none'
        ? 'none'
        : expandPath(agent);

  const proxyCommand =
    options.proxyCommand === undefined || options.proxyCommand.toLowerCase() === 'none'
      ? undefined
      : expandTokens(options.proxyCommand, {
          ...tokens,
          // Left for the caller, who replaces them when it runs the command.
          '%': '%%',
          h: '%h',
          p: '%p',
          r: '%r',
        });

  const knownHosts = (options.userKnownHostsFiles ?? DEFAULT_KNOWN_HOSTS_FILES)
    .filter((file) => file.toLowerCase() !== 'none')
    .map(expandPath);

  return {
    alias,
    hostName,
    port,
    user: options.user,
    identityFiles,
    identitiesOnly: options.identitiesOnly ?? false,
    identityAgent,
    proxyJump:
      options.proxyJump === undefined || options.proxyJump === 'none' ? [] : options.proxyJump,
    proxyCommand,
    userKnownHostsFiles: knownHosts,
    strictHostKeyChecking: options.strictHostKeyChecking,
    serverAliveInterval: options.serverAliveInterval,
    localForwards: options.localForwards,
    remoteForwards: options.remoteForwards,
    dynamicForwards: options.dynamicForwards,
  };
}

/** Files named by an Include line: ~ expanded, relative paths under ~/.ssh, globs expanded. */
function includeTargets(args: readonly string[], context: ConfigContext): string[] {
  const targets: string[] = [];
  for (const arg of args) {
    if (arg === '') continue;
    const expanded = expandTilde(arg, context.homedir);
    const path = isAbsolute(expanded) ? expanded : join(context.homedir, '.ssh', expanded);
    if (/[*?[]/.test(path)) targets.push(...context.expandGlob(path));
    else targets.push(path);
  }
  return targets;
}

function expandTilde(value: string, homedir: string): string {
  if (value === '~') return homedir;
  if (value.startsWith('~/') || value.startsWith('~\\')) return join(homedir, value.slice(2));
  return value;
}

/**
 * Replaces %x tokens from `tokens`. "%%" becomes "%" unless `tokens` maps
 * "%" to something else. Unknown tokens are left as written.
 */
export function expandTokens(value: string, tokens: Readonly<Record<string, string>>): string {
  return value.replace(/%(.)/gs, (whole, key: string) => {
    if (key === '%') return tokens['%'] ?? '%';
    return tokens[key] ?? whole;
  });
}

/**
 * Parses a ProxyJump value: "none", or comma-separated hops written as
 * [user@]host[:port] or ssh://[user@]host[:port]. IPv6 addresses go in
 * brackets. Returns null if any hop is malformed.
 */
export function parseProxyJump(value: string): JumpHost[] | 'none' | null {
  if (value.toLowerCase() === 'none') return 'none';
  const hops: JumpHost[] = [];
  for (const part of value.split(',')) {
    const hop = parseJumpHop(part.trim());
    if (hop === null) return null;
    hops.push(hop);
  }
  return hops;
}

function parseJumpHop(text: string): JumpHost | null {
  let rest = text;
  const uri = rest.toLowerCase().startsWith('ssh://');
  if (uri) {
    rest = rest.slice('ssh://'.length);
    if (rest.endsWith('/')) rest = rest.slice(0, -1);
    if (rest.includes('/')) return null;
  }
  let username: string | undefined;
  const at = rest.lastIndexOf('@');
  if (at !== -1) {
    username = rest.slice(0, at);
    rest = rest.slice(at + 1);
    if (uri) {
      try {
        username = decodeURIComponent(username);
      } catch {
        return null;
      }
    }
    if (username === '') return null;
  }
  const split = splitHostPort(rest);
  if (split === null) return null;
  const port = split.port === undefined ? 22 : parsePort(split.port, 1);
  if (port === undefined || !isPlainHost(split.host)) return null;
  return username === undefined ? { host: split.host, port } : { host: split.host, port, username };
}

/** Splits "host", "host:port" or "[v6]:port". Returns null on bad syntax. */
export function splitHostPort(text: string): { host: string; port: string | undefined } | null {
  if (text.startsWith('[')) {
    const close = text.indexOf(']');
    if (close === -1) return null;
    const host = text.slice(1, close);
    const after = text.slice(close + 1);
    if (after === '') return { host, port: undefined };
    if (!after.startsWith(':')) return null;
    return { host, port: after.slice(1) };
  }
  const colon = text.indexOf(':');
  if (colon === -1) return { host: text, port: undefined };
  if (text.indexOf(':', colon + 1) !== -1) return null;
  return { host: text.slice(0, colon), port: text.slice(colon + 1) };
}

function isPlainHost(host: string): boolean {
  return host !== '' && host.length <= 255 && !/[\s/@,]/.test(host);
}

/** A decimal port no smaller than `min` and no larger than 65535. */
export function parsePort(text: string, min: number): number | undefined {
  if (!/^\d{1,5}$/.test(text)) return undefined;
  const port = Number(text);
  return port >= min && port <= 65535 ? port : undefined;
}

function parseFlag(text: string): boolean | undefined {
  const value = text.toLowerCase();
  if (value === 'yes' || value === 'true') return true;
  if (value === 'no' || value === 'false') return false;
  return undefined;
}

function parseStrictHostKeyChecking(text: string): StrictHostKeyChecking {
  switch (text.toLowerCase()) {
    case 'yes':
    case 'true':
      return 'yes';
    case 'no':
    case 'false':
    case 'off':
      return 'no';
    case 'ask':
      return 'ask';
    case 'accept-new':
      return 'accept-new';
    default:
      return undefined;
  }
}

const TIME_UNITS: Readonly<Record<string, number>> = {
  '': 1,
  s: 1,
  m: 60,
  h: 3600,
  d: 86400,
  w: 604800,
};

/** OpenSSH time values: seconds, or runs like "1h30m" with s, m, h, d and w units. */
export function parseTime(text: string): number | undefined {
  if (!/^(\d+[smhdw]?)+$/i.test(text)) return undefined;
  let total = 0;
  for (const [, digits, unit] of text.matchAll(/(\d+)([smhdw]?)/gi)) {
    total += Number(digits) * (TIME_UNITS[(unit ?? '').toLowerCase()] ?? 1);
  }
  return Number.isSafeInteger(total) && total <= 0x7fffffff ? total : undefined;
}
