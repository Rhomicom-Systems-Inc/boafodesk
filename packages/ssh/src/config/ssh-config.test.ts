import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { importProfiles, listConfigHosts, resolveHost } from './index';
import { matchPattern } from './patterns';
import type { ConfigContext } from './types';
import { parseProxyJump, parseTime, splitArguments } from './ssh-config';

const HOME = join('/', 'home', 'ada');
const SSH_DIR = join(HOME, '.ssh');
const CONFIG = join(SSH_DIR, 'config');

/** A context over an in-memory file system. Globs use OpenSSH-style patterns. */
function context(files: Record<string, string>, overrides: Partial<ConfigContext> = {}) {
  const reads: string[] = [];
  const ctx: ConfigContext = {
    homedir: HOME,
    localUser: 'ada',
    localHost: 'workstation.lan',
    readFile: (path) => {
      reads.push(path);
      return files[path] ?? null;
    },
    expandGlob: (pattern) =>
      Object.keys(files)
        .filter((path) => matchPattern(path, pattern))
        .sort(),
    ...overrides,
  };
  return { ctx, reads };
}

function resolve(config: string, alias: string, extra: Record<string, string> = {}) {
  return resolveHost(alias, CONFIG, context({ [CONFIG]: config, ...extra }).ctx);
}

describe('config line syntax', () => {
  it('accepts any keyword case and both separators', () => {
    const host = resolve(
      ['host web', '  HOSTNAME=web.example.test', '\tpOrT = 2200', 'User\t  deploy'].join('\n'),
      'web',
    );
    expect(host.hostName).toBe('web.example.test');
    expect(host.port).toBe(2200);
    expect(host.user).toBe('deploy');
  });

  it('skips comments, blank lines and trailing comments', () => {
    const host = resolve(
      ['# a comment', '', 'Host web # trailing', '  # indented comment', '  User ops # note'].join(
        '\r\n',
      ),
      'web',
    );
    expect(host.user).toBe('ops');
  });

  it('splits quoted arguments and escapes', () => {
    expect(splitArguments('"a b" c\\ d \'e "f"\' g\\"h')).toEqual(['a b', 'c d', 'e "f"', 'g"h']);
    expect(splitArguments('one #two three')).toEqual(['one']);
    expect(splitArguments('"open')).toBeNull();
  });

  it('keeps quoted spaces in an IdentityFile path', () => {
    const host = resolve('Host web\n  IdentityFile "~/keys/my key"', 'web');
    expect(host.identityFiles).toEqual([join(HOME, 'keys', 'my key')]);
  });

  it('ignores a line with an unclosed quote', () => {
    const host = resolve('Host web\n  User "broken\n  User fine', 'web');
    expect(host.user).toBe('fine');
  });
});

describe('Host blocks', () => {
  it('uses the first value obtained', () => {
    const config = ['Host web', '  User first', 'Host *', '  User second', '  Port 2022'].join(
      '\n',
    );
    const host = resolve(config, 'web');
    expect(host.user).toBe('first');
    expect(host.port).toBe(2022);
  });

  it('applies options before any Host line to every host', () => {
    expect(resolve('User global\nHost web\n  User web', 'web').user).toBe('global');
  });

  it('matches * and ? wildcards, case-insensitively', () => {
    const config = 'Host db-?.example.test\n  User db\nHost *.EXAMPLE.test\n  User any';
    expect(resolve(config, 'db-1.example.test').user).toBe('db');
    expect(resolve(config, 'db-10.example.test').user).toBe('any');
    expect(resolve(config, 'DB-2.Example.Test').user).toBe('db');
    expect(resolve(config, 'other.test').user).toBeUndefined();
  });

  it('matches any of several whitespace-separated patterns', () => {
    const config = 'Host alpha beta\n  User pair';
    expect(resolve(config, 'beta').user).toBe('pair');
    expect(resolve(config, 'gamma').user).toBeUndefined();
  });

  it('lets a negated pattern exclude a host', () => {
    const config = 'Host *.example.test !secret.example.test\n  User wide';
    expect(resolve(config, 'web.example.test').user).toBe('wide');
    expect(resolve(config, 'secret.example.test').user).toBeUndefined();
  });

  it('never matches with only a negated pattern', () => {
    expect(resolve('Host !web\n  User nobody', 'other').user).toBeUndefined();
  });
});

describe('Match blocks', () => {
  it('matches host against HostName and originalhost against the alias', () => {
    const config = [
      'Host short',
      '  HostName long.example.test',
      'Match host long.example.test',
      '  User by-hostname',
      'Match originalhost short',
      '  Port 2201',
    ].join('\n');
    const host = resolve(config, 'short');
    expect(host.user).toBe('by-hostname');
    expect(host.port).toBe(2201);
  });

  it('matches user and localuser', () => {
    const config = [
      'Host web',
      '  User deploy',
      'Match user deploy localuser ada',
      '  Port 2300',
      'Match user root',
      '  IdentitiesOnly yes',
    ].join('\n');
    const host = resolve(config, 'web');
    expect(host.port).toBe(2300);
    expect(host.identitiesOnly).toBe(false);
  });

  it('defaults Match user to the local user', () => {
    expect(resolve('Match user ada\n  Port 2400', 'anything').port).toBe(2400);
  });

  it('supports negated criteria and comma lists', () => {
    const config = 'Match !host a.test,b.test\n  User not-ab\nMatch host a.test,b.test\n  User ab';
    expect(resolve(config, 'c.test').user).toBe('not-ab');
    expect(resolve(config, 'b.test').user).toBe('ab');
  });

  it('applies Match all', () => {
    expect(resolve('Host x\n  User x\nMatch all\n  User everyone', 'y').user).toBe('everyone');
  });

  it('never runs exec and treats any exec line as not matching', () => {
    const config = 'Match exec "true"\n  User exec\nMatch !exec "false"\n  Port 2500';
    const host = resolve(config, 'web');
    expect(host.user).toBeUndefined();
    expect(host.port).toBe(22);
  });

  it('does not apply criteria it cannot evaluate', () => {
    expect(resolve('Match localnetwork 10.0.0.0/8\n  User lan', 'web').user).toBeUndefined();
  });

  it('applies canonical and final blocks in a second pass', () => {
    const config = [
      'Match final host *.internal.test',
      '  User final-user',
      'Host jump',
      '  HostName box.internal.test',
      'Match canonical',
      '  Port 2600',
    ].join('\n');
    const host = resolve(config, 'jump');
    expect(host.user).toBe('final-user');
    expect(host.port).toBe(2600);
    expect(resolve('Match canonical\n  Port 2600', 'jump').port).toBe(22);
  });

  it('matches Host lines against HostName in the final pass', () => {
    const config = [
      'Host alias',
      '  HostName real.example.test',
      'Host real.example.test',
      '  User second-pass',
      'Match final',
    ].join('\n');
    expect(resolve(config, 'alias').user).toBe('second-pass');
    expect(resolve(config.replace('Match final', ''), 'alias').user).toBeUndefined();
  });

  it('keeps the first value across Host and Match in file order', () => {
    const config = [
      'Match originalhost web',
      '  Port 3001',
      'Host web',
      '  Port 3002',
      '  User from-host',
      'Match all',
      '  User from-match',
    ].join('\n');
    const host = resolve(config, 'web');
    expect(host.port).toBe(3001);
    expect(host.user).toBe('from-host');
  });
});

describe('Include', () => {
  it('reads relative paths from ~/.ssh and ~ paths from home', () => {
    const files = {
      [CONFIG]: 'Include conf.d/web.conf ~/extra.conf\nHost *\n  User fallback',
      [join(SSH_DIR, 'conf.d', 'web.conf')]: 'Host web\n  HostName web.example.test',
      [join(HOME, 'extra.conf')]: 'Host web\n  Port 2022',
    };
    const host = resolveHost('web', CONFIG, context(files).ctx);
    expect(host.hostName).toBe('web.example.test');
    expect(host.port).toBe(2022);
    expect(host.user).toBe('fallback');
  });

  it('expands globs in name order', () => {
    const files = {
      [CONFIG]: 'Include ~/.ssh/conf.d/*.conf',
      [join(SSH_DIR, 'conf.d', 'b.conf')]: 'Host web\n  User from-b',
      [join(SSH_DIR, 'conf.d', 'a.conf')]: 'Host web\n  User from-a',
    };
    expect(resolveHost('web', CONFIG, context(files).ctx).user).toBe('from-a');
  });

  it('ignores missing include files', () => {
    expect(resolve('Include missing.conf\nUser after', 'web').user).toBe('after');
  });

  it('applies an included file only when the including block applies', () => {
    const files = {
      [CONFIG]: 'Host web\n  Include web.conf\nHost db\n  Include web.conf',
      [join(SSH_DIR, 'web.conf')]: 'Port 2700\nHost *\n  User star',
    };
    const web = resolveHost('web', CONFIG, context(files).ctx);
    expect(web.port).toBe(2700);
    expect(web.user).toBe('star');
    const other = resolveHost('other', CONFIG, context(files).ctx);
    expect(other.port).toBe(22);
    expect(other.user).toBeUndefined();
  });

  it('restores the including block state after the include', () => {
    const files = {
      [CONFIG]: 'Host web\n  Include other.conf\n  User after-include',
      [join(SSH_DIR, 'other.conf')]: 'Host nothing-matches',
    };
    expect(resolveHost('web', CONFIG, context(files).ctx).user).toBe('after-include');
  });

  it('stops an include cycle', () => {
    const a = join(SSH_DIR, 'a.conf');
    const b = join(SSH_DIR, 'b.conf');
    const files = {
      [CONFIG]: 'Include a.conf\nUser done',
      [a]: 'Include b.conf\nPort 2800',
      [b]: 'Include a.conf\nInclude config\nIdentitiesOnly yes',
    };
    const { ctx, reads } = context(files);
    const host = resolveHost('web', CONFIG, ctx);
    expect(host.user).toBe('done');
    expect(host.port).toBe(2800);
    expect(host.identitiesOnly).toBe(true);
    expect(reads.filter((path) => path === a)).toHaveLength(1);
  });

  it('stops after 16 levels of nesting', () => {
    const files: Record<string, string> = { [CONFIG]: 'Include level1.conf' };
    for (let level = 1; level <= 20; level++) {
      files[join(SSH_DIR, `level${level}.conf`)] =
        `Include level${level + 1}.conf\nIdentityFile ~/level${level}`;
    }
    const host = resolveHost('web', CONFIG, context(files).ctx);
    expect(host.identityFiles).toHaveLength(16);
    expect(host.identityFiles[0]).toBe(join(HOME, 'level16'));
  });
});

describe('tokens and defaults', () => {
  it('defaults the port, host name and identity files', () => {
    const host = resolve('', 'plain.example.test');
    expect(host.hostName).toBe('plain.example.test');
    expect(host.port).toBe(22);
    expect(host.user).toBeUndefined();
    expect(host.identityFiles).toEqual(
      ['id_rsa', 'id_ecdsa', 'id_ed25519'].map((name) => join(SSH_DIR, name)),
    );
    expect(host.userKnownHostsFiles).toEqual([
      join(SSH_DIR, 'known_hosts'),
      join(SSH_DIR, 'known_hosts2'),
    ]);
    expect(host.identityAgent).toBeUndefined();
    expect(host.proxyCommand).toBeUndefined();
    expect(host.proxyJump).toEqual([]);
    expect(host.strictHostKeyChecking).toBeUndefined();
  });

  it('expands %h in HostName', () => {
    expect(resolve('Host *.lan\n  HostName %h.example.test', 'box.lan').hostName).toBe(
      'box.lan.example.test',
    );
  });

  it('expands tokens in IdentityFile with final values', () => {
    const config = [
      'Host web',
      '  HostName web.example.test',
      '  IdentityFile ~/.ssh/%n_%h_%p_%r',
      '  IdentityFile %d/keys/%u@%l-%L-100%%',
      '  User deploy',
      '  Port 2222',
    ].join('\n');
    expect(resolve(config, 'web').identityFiles).toEqual([
      join(SSH_DIR, 'web_web.example.test_2222_deploy'),
      `${HOME}/keys/ada@workstation.lan-workstation-100%`,
    ]);
  });

  it('uses the local user for %r when no User is set', () => {
    expect(resolve('IdentityFile /keys/%r', 'web').identityFiles).toEqual(['/keys/ada']);
  });

  it('expands UserKnownHostsFile entries and drops none', () => {
    const config = 'Host web\n  UserKnownHostsFile ~/.ssh/kh_%h none /etc/kh\nUserKnownHostsFile x';
    expect(resolve(config, 'web').userKnownHostsFiles).toEqual([
      join(SSH_DIR, 'kh_web'),
      '/etc/kh',
    ]);
    expect(resolve('UserKnownHostsFile none', 'web').userKnownHostsFiles).toEqual([]);
  });

  it('keeps %h %p %r in ProxyCommand and expands the rest', () => {
    const config = 'Host web\n  ProxyCommand nc -X 5 -x proxy:1080 %h %p # %r %n %%h';
    expect(resolve(config, 'web').proxyCommand).toBe('nc -X 5 -x proxy:1080 %h %p # %r web %%h');
    expect(resolve('ProxyCommand none', 'web').proxyCommand).toBeUndefined();
  });

  it('reads IdentityAgent, IdentitiesOnly, StrictHostKeyChecking and ServerAliveInterval', () => {
    const config = [
      'IdentityAgent ~/agent.sock',
      'IdentitiesOnly yes',
      'StrictHostKeyChecking accept-new',
      'ServerAliveInterval 1m30s',
    ].join('\n');
    const host = resolve(config, 'web');
    expect(host.identityAgent).toBe(join(HOME, 'agent.sock'));
    expect(host.identitiesOnly).toBe(true);
    expect(host.strictHostKeyChecking).toBe('accept-new');
    expect(host.serverAliveInterval).toBe(90);
    expect(resolve('IdentityAgent none', 'web').identityAgent).toBe('none');
    expect(resolve('IdentityAgent SSH_AUTH_SOCK\nIdentityAgent x', 'web').identityAgent).toBe(
      undefined,
    );
    expect(resolve('StrictHostKeyChecking off', 'web').strictHostKeyChecking).toBe('no');
  });

  it('parses time values', () => {
    expect(parseTime('45')).toBe(45);
    expect(parseTime('2h')).toBe(7200);
    expect(parseTime('1w1d')).toBe(691200);
    expect(parseTime('ten')).toBeUndefined();
  });

  it('ignores invalid ports', () => {
    expect(resolve('Port 70000\nPort 2022', 'web').port).toBe(2022);
  });
});

describe('ProxyJump', () => {
  it('parses user, host, port, IPv6 and ssh:// hops', () => {
    expect(
      parseProxyJump('ops@bastion:2222,[2001:db8::1]:22,ssh://me%40corp@gw.test:8022/'),
    ).toEqual([
      { host: 'bastion', port: 2222, username: 'ops' },
      { host: '2001:db8::1', port: 22 },
      { host: 'gw.test', port: 8022, username: 'me@corp' },
    ]);
    expect(parseProxyJump('NONE')).toBe('none');
    expect(parseProxyJump('host:notaport')).toBeNull();
    expect(parseProxyJump('a,,b')).toBeNull();
  });

  it('lets the first of ProxyJump and ProxyCommand win', () => {
    const jumpFirst = resolve('ProxyJump bastion\nProxyCommand nc %h %p', 'web');
    expect(jumpFirst.proxyJump).toEqual([{ host: 'bastion', port: 22 }]);
    expect(jumpFirst.proxyCommand).toBeUndefined();
    const commandFirst = resolve('ProxyCommand nc %h %p\nProxyJump bastion', 'web');
    expect(commandFirst.proxyJump).toEqual([]);
    expect(commandFirst.proxyCommand).toBe('nc %h %p');
  });

  it('lets ProxyJump none block later values', () => {
    const config = 'Host web\n  ProxyJump none\nHost *\n  ProxyJump bastion';
    expect(resolve(config, 'web').proxyJump).toEqual([]);
    expect(resolve(config, 'db').proxyJump).toEqual([{ host: 'bastion', port: 22 }]);
  });
});

describe('forwards', () => {
  it('collects every forward line', () => {
    const config = [
      'Host web',
      '  LocalForward 8080 localhost:80',
      '  LocalForward=[::1]:9090 [2001:db8::5]:443',
      '  RemoteForward 0.0.0.0:2022 127.0.0.1:22',
      '  RemoteForward 1080',
      '  DynamicForward 1081',
    ].join('\n');
    const host = resolve(config, 'web');
    expect(host.localForwards).toEqual([
      { bind: '8080', dest: 'localhost:80' },
      { bind: '[::1]:9090', dest: '[2001:db8::5]:443' },
    ]);
    expect(host.remoteForwards).toEqual([{ bind: '0.0.0.0:2022', dest: '127.0.0.1:22' }]);
    expect(host.dynamicForwards).toEqual(['1081']);
  });
});

describe('listConfigHosts', () => {
  it('lists concrete hosts from every file once', () => {
    const files = {
      [CONFIG]:
        'Host web db *.lan\n  User x\nInclude more.conf\nHost Web !bad\nMatch host match-only',
      [join(SSH_DIR, 'more.conf')]: 'Host cache\nInclude config',
    };
    expect(listConfigHosts(CONFIG, context(files).ctx)).toEqual(['web', 'db', 'cache']);
  });
});

describe('importProfiles', () => {
  const config = [
    'Host bastion',
    '  HostName bastion.example.test',
    '  User jumper',
    '  Port 2201',
    '',
    'Host app',
    '  HostName 10.0.0.5',
    '  User deploy',
    '  Port 2222',
    '  IdentityFile ~/.ssh/app_key',
    '  IdentityFile ~/.ssh/second_key',
    '  ProxyJump bastion,ops@edge.example.test:2022',
    '  LocalForward 8080 localhost:80',
    '  LocalForward *:8443 [2001:db8::5]:443',
    '  LocalForward 9000 /var/run/app.sock',
    '  RemoteForward [::1]:2022 127.0.0.1:22',
    '  DynamicForward 127.0.0.2:1080',
    '  ServerAliveInterval 15',
    '',
    'Host nokeys',
    '  IdentityAgent none',
    '  ProxyCommand ssh -W %h:%p gateway',
    '  ServerAliveInterval 2h',
    '',
    'Host *.internal !secret.internal',
    '  User internal',
    '',
    'Host toolong',
    `  HostName ${'h'.repeat(300)}`,
  ].join('\n');

  const run = () => {
    let next = 0;
    return importProfiles(CONFIG, context({ [CONFIG]: config }).ctx, () => `id-${++next}`);
  };

  it('imports one profile per concrete host', () => {
    const { profiles } = run();
    expect(profiles.map((p) => p.name)).toEqual(['bastion', 'app', 'nokeys']);
    const bastion = profiles[0];
    expect(bastion).toEqual({
      id: 'id-1',
      name: 'bastion',
      folder: 'Imported',
      host: 'bastion.example.test',
      port: 2201,
      username: 'jumper',
      useAgent: true,
      jumpHosts: [],
      forwards: [],
      keepAliveInterval: 30,
      hasPassword: false,
      hasPassphrase: false,
    });
    expect(bastion?.identityFile).toBeUndefined();
  });

  it('maps keys, jump hosts, forwards and keep-alive', () => {
    const app = run().profiles[1];
    expect(app?.host).toBe('10.0.0.5');
    expect(app?.port).toBe(2222);
    expect(app?.username).toBe('deploy');
    expect(app?.identityFile).toBe(join(SSH_DIR, 'app_key'));
    expect(app?.jumpHosts).toEqual([
      { host: 'bastion.example.test', port: 2201, username: 'jumper', profileId: 'id-1' },
      { host: 'edge.example.test', port: 2022, username: 'ops' },
    ]);
    expect(app?.forwards).toEqual([
      { type: 'local', bindHost: '127.0.0.1', bindPort: 8080, destHost: 'localhost', destPort: 80 },
      {
        type: 'local',
        bindHost: '0.0.0.0',
        bindPort: 8443,
        destHost: '2001:db8::5',
        destPort: 443,
      },
      { type: 'remote', bindHost: '::1', bindPort: 2022, destHost: '127.0.0.1', destPort: 22 },
      { type: 'dynamic', bindHost: '127.0.0.2', bindPort: 1080 },
    ]);
    expect(app?.keepAliveInterval).toBe(15);
  });

  it('turns IdentityAgent none off and keeps the ProxyCommand tokens', () => {
    const nokeys = run().profiles[2];
    expect(nokeys?.useAgent).toBe(false);
    expect(nokeys?.proxyCommand).toBe('ssh -W %h:%p gateway');
    expect(nokeys?.keepAliveInterval).toBe(3600);
    expect(nokeys?.host).toBe('nokeys');
  });

  it('reports patterns and invalid hosts as skipped', () => {
    const { skipped } = run();
    expect(skipped.map((s) => s.host)).toEqual(['*.internal', '!secret.internal', 'toolong']);
    expect(skipped[0]?.reason).toMatch(/wildcard/i);
    expect(skipped[1]?.reason).toMatch(/negated/i);
    expect(skipped[2]?.reason).toMatch(/host/);
  });
});
