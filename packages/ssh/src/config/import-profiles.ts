import { sshProfileSchema } from '@boafodesk/contracts';
import type { ForwardSpec, JumpHost, SshProfile } from '@boafodesk/contracts';
import {
  collectHostPatterns,
  parsePort,
  resolveHost,
  resolveHostDetails,
  splitHostPort,
} from './ssh-config';
import type { ConfigContext, ResolvedHost } from './types';

const IMPORT_FOLDER = 'Imported';
const DEFAULT_KEEP_ALIVE = 30;
const MAX_KEEP_ALIVE = 3600;
const LOOPBACK = '127.0.0.1';
const ANY_ADDRESS = '0.0.0.0';

/**
 * Turns config Host entries into profiles. `newId` makes profile ids.
 *
 * One profile per Host name without wildcards or negation, named after the
 * alias, in the "Imported" folder. Patterns go to `skipped`, as do hosts whose
 * settings do not fit a profile. Forwards that a profile cannot hold (Unix
 * sockets) are left out of that profile. Jump hosts are resolved through the
 * config the way ssh resolves them, and point at the imported profile of the
 * same name when there is one.
 */
export function importProfiles(
  configPath: string,
  context: ConfigContext,
  newId: () => string,
): { profiles: SshProfile[]; skipped: { host: string; reason: string }[] } {
  const { concrete, patterns } = collectHostPatterns(configPath, context);
  const skipped = patterns.map((host) => ({
    host,
    reason: host.startsWith('!')
      ? 'Negated pattern, not a single host'
      : 'Wildcard pattern, not a single host',
  }));

  const profiles: SshProfile[] = [];
  const hopAliases = new Map<SshProfile, (string | undefined)[]>();
  for (const alias of concrete) {
    const { host, identityFilesConfigured } = resolveHostDetails(alias, configPath, context);
    const hops = host.proxyJump.map((hop) => resolveHop(hop, configPath, context));
    const candidate = {
      id: newId(),
      name: alias,
      folder: IMPORT_FOLDER,
      host: host.hostName,
      port: host.port,
      username: host.user,
      identityFile: identityFilesConfigured ? host.identityFiles[0] : undefined,
      useAgent: host.identityAgent !== 'none',
      jumpHosts: hops.map((hop) => hop.jump),
      proxyCommand: host.proxyCommand,
      forwards: toForwardSpecs(host),
      keepAliveInterval: Math.min(host.serverAliveInterval ?? DEFAULT_KEEP_ALIVE, MAX_KEEP_ALIVE),
      hasPassword: false,
      hasPassphrase: false,
    };
    const parsed = sshProfileSchema.safeParse(candidate);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where = issue === undefined ? '' : `${issue.path.join('.')}: `;
      skipped.push({
        host: alias,
        reason: `Settings do not fit a profile (${where}${issue?.message ?? 'invalid'})`,
      });
      continue;
    }
    profiles.push(parsed.data);
    hopAliases.set(
      parsed.data,
      hops.map((hop) => hop.alias),
    );
  }

  // Link jump hosts to the imported profile with the same alias.
  const idByAlias = new Map(profiles.map((profile) => [profile.name.toLowerCase(), profile.id]));
  for (const profile of profiles) {
    const aliases = hopAliases.get(profile) ?? [];
    profile.jumpHosts = profile.jumpHosts.map((jump, index) => {
      const alias = aliases[index]?.toLowerCase();
      const profileId = alias === undefined ? undefined : idByAlias.get(alias);
      return profileId === undefined || profileId === profile.id ? jump : { ...jump, profileId };
    });
  }

  return { profiles, skipped };
}

/**
 * ssh connects to a jump host as if it were typed on the command line, so
 * the config applies to it: HostName, Port and User come from the config
 * unless the ProxyJump entry gives them.
 */
function resolveHop(
  hop: JumpHost,
  configPath: string,
  context: ConfigContext,
): { jump: JumpHost; alias: string } {
  const resolved = resolveHost(hop.host, configPath, context);
  const explicitPort = hop.port !== 22;
  const username = hop.username ?? resolved.user;
  const jump: JumpHost = {
    host: resolved.hostName,
    port: explicitPort ? hop.port : resolved.port,
    ...(username === undefined ? {} : { username }),
  };
  return { jump, alias: hop.host };
}

/** Converts the config's forwards, leaving out those a ForwardSpec cannot describe. */
export function toForwardSpecs(host: ResolvedHost): ForwardSpec[] {
  const specs: ForwardSpec[] = [];
  for (const { bind, dest } of host.localForwards) {
    const from = parseBind(bind);
    const to = parseDestination(dest);
    if (from !== null && to !== null) specs.push({ type: 'local', ...from, ...to });
  }
  for (const { bind, dest } of host.remoteForwards) {
    const from = parseBind(bind);
    const to = parseDestination(dest);
    if (from !== null && to !== null) specs.push({ type: 'remote', ...from, ...to });
  }
  for (const bind of host.dynamicForwards) {
    const from = parseBind(bind);
    if (from !== null) specs.push({ type: 'dynamic', ...from });
  }
  return specs;
}

/**
 * Parses a forward's listening side: "port", "address:port" or
 * "[v6]:port". A bare port listens on 127.0.0.1. An empty address or "*"
 * means every interface. Unix socket paths return null.
 */
export function parseBind(text: string): { bindHost: string; bindPort: number } | null {
  if (text.includes('/')) return null;
  if (/^\d+$/.test(text)) {
    const port = parsePort(text, 0);
    return port === undefined ? null : { bindHost: LOOPBACK, bindPort: port };
  }
  const split = splitHostPort(text);
  if (split === null || split.port === undefined) return null;
  const port = parsePort(split.port, 0);
  if (port === undefined) return null;
  const host = split.host === '' || split.host === '*' ? ANY_ADDRESS : split.host;
  return { bindHost: host, bindPort: port };
}

/** Parses a forward's target: "host:port" or "[v6]:port". Unix socket paths return null. */
export function parseDestination(text: string): { destHost: string; destPort: number } | null {
  if (text.includes('/')) return null;
  const split = splitHostPort(text);
  if (split === null || split.port === undefined || split.host === '') return null;
  const port = parsePort(split.port, 1);
  return port === undefined ? null : { destHost: split.host, destPort: port };
}
