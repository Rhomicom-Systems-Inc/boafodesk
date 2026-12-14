import { join } from 'node:path';
import {
  UserFacingError,
  type ForwardSpec,
  type JumpHost,
  type SecretStore,
  type SshProfile,
  type SshTarget,
} from '@boafodesk/contracts';
import type { ConfigContext, ResolvedHost } from '../config';
import type { ConnectPlan, HopPlan } from '../host/protocol';
import type { SshParser } from './parser';

/** What main keeps about each hop, beside the plan it hands to remote-host. */
export interface HopInfo {
  readonly label: string;
  readonly host: string;
  readonly port: number;
  readonly username: string;
  /** The profile whose secrets this hop uses, if any. */
  readonly profileId: string | undefined;
  /** Extra known_hosts files from UserKnownHostsFile in the config. */
  readonly knownHostsFiles: readonly string[];
}

export interface BuiltPlan {
  readonly plan: ConnectPlan;
  readonly hops: readonly HopInfo[];
  readonly title: string;
}

export interface PlanDeps {
  readonly parser: SshParser;
  readonly configPath: string;
  readonly context: ConfigContext;
  readonly homedir: string;
  readonly defaultUser: string;
  getProfile(id: string): Promise<SshProfile | null>;
  /** The SecretStore when one is provided and unlocked, else null. */
  secrets(): SecretStore | null;
  /** The agent to use, given the IdentityAgent setting (undefined for the default). */
  agentFor(identityAgent: string | undefined): string | undefined;
  exists(path: string): boolean;
  newId(): string;
}

const DEFAULT_KEEPALIVE_SECONDS = 30;
const DEFAULT_IDENTITIES = ['id_ed25519', 'id_ecdsa', 'id_rsa'];

interface HopSource {
  host: string;
  port: number;
  username: string | undefined;
  identityFiles: string[];
  /** True when identityFiles is a key file the user named. */
  keyFirst: boolean;
  useAgent: boolean;
  identityAgent: string | undefined;
  profileId: string | undefined;
  knownHostsFiles: readonly string[];
}

/** "user@host", with ":port" when the port is not 22, so tabs to two ports differ. */
export function tabTitle(user: string, host: string, port: number): string {
  if (port === 22) return `${user}@${host}`;
  return `${user}@${host.includes(':') ? `[${host}]` : host}:${port}`;
}

export function expandHome(path: string, homedir: string): string {
  if (path === '~') return homedir;
  if (path.startsWith('~/') || path.startsWith('~\\')) return join(homedir, path.slice(2));
  return path;
}

export class PlanBuilder {
  constructor(private readonly deps: PlanDeps) {}

  /** Resolves a Host alias through ~/.ssh/config. Null when the config cannot be used. */
  private resolve(alias: string): ResolvedHost | null {
    try {
      return this.deps.parser.resolveHost(alias, this.deps.configPath, this.deps.context);
    } catch (error) {
      // A broken or unreadable config must not stop a connection to a literal host.
      console.error(
        `Cannot apply ~/.ssh/config to ${alias}:`,
        error instanceof Error ? error.message : error,
      );
      return null;
    }
  }

  private defaultIdentities(): string[] {
    return DEFAULT_IDENTITIES.map((name) => join(this.deps.homedir, '.ssh', name)).filter((path) =>
      this.deps.exists(path),
    );
  }

  private fromProfile(profile: SshProfile): HopSource {
    const resolved = this.resolve(profile.host);
    return {
      host: profile.host,
      port: profile.port,
      username: profile.username,
      identityFiles: profile.identityFile
        ? [expandHome(profile.identityFile, this.deps.homedir)]
        : this.defaultIdentities(),
      keyFirst: Boolean(profile.identityFile),
      useAgent: profile.useAgent,
      identityAgent: undefined,
      profileId: profile.id,
      knownHostsFiles: resolved?.userKnownHostsFiles ?? [],
    };
  }

  private fromAlias(
    alias: string,
    port: number | undefined,
    username: string | undefined,
    resolved: ResolvedHost | null,
  ): HopSource {
    // The config lists the default key names when it sets none. As ssh does,
    // skip files that are not there instead of reporting each one.
    const files = (resolved?.identityFiles ?? [])
      .map((f) => expandHome(f, this.deps.homedir))
      .filter((path) => this.deps.exists(path));
    return {
      host: resolved?.hostName ?? alias,
      port: port ?? resolved?.port ?? 22,
      username: username ?? resolved?.user,
      identityFiles: files.length > 0 ? files : this.defaultIdentities(),
      keyFirst: false,
      useAgent: true,
      identityAgent: resolved?.identityAgent,
      profileId: undefined,
      knownHostsFiles: resolved?.userKnownHostsFiles ?? [],
    };
  }

  private async fromJump(jump: JumpHost): Promise<HopSource> {
    if (jump.profileId) {
      const profile = await this.deps.getProfile(jump.profileId);
      if (!profile)
        throw new UserFacingError('A jump host profile of this connection no longer exists');
      return this.fromProfile(profile);
    }
    const resolved = this.resolve(jump.host);
    // 22 is the schema default, so only another value overrides the config.
    const port = jump.port !== 22 ? jump.port : (resolved?.port ?? 22);
    return this.fromAlias(jump.host, port, jump.username, resolved);
  }

  private async hop(source: HopSource): Promise<{ plan: HopPlan; info: HopInfo }> {
    const username = source.username ?? this.deps.defaultUser;
    const label = `${username}@${source.host}:${source.port}`;
    let password: string | undefined;
    let passphrase: string | undefined;
    const secrets = this.deps.secrets();
    if (source.profileId && secrets) {
      password = (await secrets.get(`ssh:${source.profileId}:password`)) ?? undefined;
      passphrase = (await secrets.get(`ssh:${source.profileId}:passphrase`)) ?? undefined;
    }
    const agent = source.useAgent ? this.deps.agentFor(source.identityAgent) : undefined;
    return {
      plan: {
        label,
        host: source.host,
        port: source.port,
        username,
        ...(password !== undefined ? { password } : {}),
        ...(passphrase !== undefined ? { passphrase } : {}),
        identityFiles: source.identityFiles,
        ...(source.keyFirst ? { keyFirst: true } : {}),
        ...(agent !== undefined ? { agent } : {}),
        canSave: source.profileId !== undefined,
      },
      info: {
        label,
        host: source.host,
        port: source.port,
        username,
        profileId: source.profileId,
        knownHostsFiles: source.knownHostsFiles,
      },
    };
  }

  /**
   * `shell` false builds a plan for SFTP only: no shell, and the profile's
   * forwards are left out. `withForwards` false leaves the forwards out of a
   * plan with a shell, for a duplicate tab.
   */
  async build(
    target: SshTarget,
    cols: number,
    rows: number,
    shell = true,
    withForwards = true,
  ): Promise<BuiltPlan> {
    let source: HopSource;
    let jumps: readonly JumpHost[];
    let proxyCommand: string | undefined;
    let keepAlive: number;
    let forwards: readonly ForwardSpec[] = [];
    let title: string;

    if ('profileId' in target) {
      const profile = await this.deps.getProfile(target.profileId);
      if (!profile) throw new UserFacingError('This SSH profile no longer exists');
      source = this.fromProfile(profile);
      jumps = profile.jumpHosts;
      proxyCommand = profile.proxyCommand;
      keepAlive = profile.keepAliveInterval;
      forwards = profile.forwards;
      title = tabTitle(source.username ?? this.deps.defaultUser, profile.host, source.port);
    } else {
      const resolved = this.resolve(target.host);
      source = this.fromAlias(target.host, target.port, target.username, resolved);
      if (target.identityFile !== undefined) {
        // First, as with ssh -i, and not filtered by exists: a missing
        // file the user named is reported.
        const named = expandHome(target.identityFile, this.deps.homedir);
        source = {
          ...source,
          identityFiles: [named, ...source.identityFiles.filter((path) => path !== named)],
          keyFirst: true,
        };
      }
      jumps = resolved?.proxyJump ?? [];
      proxyCommand = resolved?.proxyCommand;
      keepAlive = resolved?.serverAliveInterval ?? DEFAULT_KEEPALIVE_SECONDS;
      title = tabTitle(source.username ?? this.deps.defaultUser, target.host, source.port);
    }

    const sources = [...(await Promise.all(jumps.map((jump) => this.fromJump(jump)))), source];
    const hops = await Promise.all(sources.map((s) => this.hop(s)));
    return {
      plan: {
        hops: hops.map((h) => h.plan),
        ...(proxyCommand ? { proxyCommand } : {}),
        keepaliveIntervalMs: keepAlive * 1000,
        cols,
        rows,
        forwards:
          shell && withForwards
            ? forwards.map((spec) => ({ forwardId: this.deps.newId(), spec }))
            : [],
        shell,
      },
      hops: hops.map((h) => h.info),
      title,
    };
  }
}
