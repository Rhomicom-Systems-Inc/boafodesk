import { existsSync, readdirSync, statSync } from 'node:fs';
import { hostname, userInfo } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import type { ConfigContext } from '../config';
import { readTextOrNull } from './files';

const WILDCARD = /[*?]/;

/** Turns one glob segment with * and ? into a regular expression. */
export function segmentPattern(segment: string): RegExp {
  let source = '';
  for (const char of segment) {
    if (char === '*') source += '[^/\\\\]*';
    else if (char === '?') source += '[^/\\\\]';
    else source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${source}$`);
}

/**
 * Expands an Include pattern. Wildcards are supported in the last path
 * segment only, which covers the usual "~/.ssh/config.d/*". Like the shell,
 * a wildcard does not match a leading dot. Relative patterns are taken from
 * ~/.ssh, as OpenSSH does for the user's config. Returns files sorted by name.
 */
export function expandGlob(pattern: string, homedir: string): string[] {
  const absolute = isAbsolute(pattern) ? pattern : join(homedir, '.ssh', pattern);
  if (!WILDCARD.test(absolute)) return [absolute];
  const folder = dirname(absolute);
  const last = basename(absolute);
  if (WILDCARD.test(folder)) return [];
  let names: string[];
  try {
    names = readdirSync(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const regex = segmentPattern(last);
  return names
    .filter((name) => regex.test(name) && (last.startsWith('.') || !name.startsWith('.')))
    .sort()
    .map((name) => join(folder, name))
    .filter((path) => {
      try {
        return statSync(path).isFile();
      } catch {
        // A dangling link or a file removed meanwhile is not a match.
        return false;
      }
    });
}

export function localUser(): string {
  try {
    return userInfo().username;
  } catch {
    // userInfo throws when the user has no passwd entry, e.g. in some containers.
    return process.env['USER'] ?? process.env['USERNAME'] ?? 'user';
  }
}

/** The context the config parser needs, backed by the real file system. */
export function configContext(homedir: string): ConfigContext {
  return {
    homedir,
    localUser: localUser(),
    localHost: hostname(),
    readFile: readTextOrNull,
    expandGlob: (pattern) => expandGlob(pattern, homedir),
  };
}

/** Windows OpenSSH agent's named pipe. */
export const WINDOWS_AGENT_PIPE = '\\\\.\\pipe\\openssh-ssh-agent';

/**
 * Which agent to offer ssh2. `identityAgent` comes from the config: "none"
 * turns the agent off, "SSH_AUTH_SOCK" or "$VAR" names an environment
 * variable, anything else is a socket path. On Windows the OpenSSH agent
 * pipe is used when it exists, else "pageant".
 */
export function chooseAgent(
  identityAgent: string | undefined,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  exists: (path: string) => boolean = existsSync,
): string | undefined {
  if (identityAgent === 'none') return undefined;
  if (identityAgent !== undefined) {
    const name = identityAgent.startsWith('$') ? identityAgent.slice(1) : identityAgent;
    if (name === 'SSH_AUTH_SOCK' || identityAgent.startsWith('$')) {
      const value = env[name];
      return value ? value : undefined;
    }
    return identityAgent;
  }
  if (platform === 'win32') {
    return exists(WINDOWS_AGENT_PIPE) ? WINDOWS_AGENT_PIPE : 'pageant';
  }
  const socket = env['SSH_AUTH_SOCK'];
  return socket ? socket : undefined;
}
