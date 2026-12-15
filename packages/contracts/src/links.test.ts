import { describe, expect, it } from 'vitest';
import {
  formatAddress,
  ftpsSecurity,
  LINK_ADDRESS_MAX,
  linkAddressSchema,
  linkFromInit,
  parseAddress,
  type LinkAddress,
  type LinkParseError,
} from './links';

function parsed(text: string, kind?: Parameters<typeof parseAddress>[1]) {
  const result = parseAddress(text, kind);
  if (!result.ok) throw new Error(`${text} refused: ${result.error}`);
  return result;
}

describe('parseAddress', () => {
  it.each<[string, LinkAddress]>([
    ['ssh://host', { kind: 'ssh', host: 'host', port: 22, user: null, path: '' }],
    [
      'ssh://me@Host.Example:2222',
      { kind: 'ssh', host: 'host.example', port: 2222, user: 'me', path: '' },
    ],
    ['ssh://me@host/', { kind: 'ssh', host: 'host', port: 22, user: 'me', path: '' }],
    [
      'SFTP://me@10.0.0.5/var/log',
      { kind: 'sftp', host: '10.0.0.5', port: 22, user: 'me', path: '/var/log' },
    ],
    ['ftp://files.example', { kind: 'ftp', host: 'files.example', port: 21, user: null, path: '' }],
    [
      'ftps://files.example:990/pub',
      { kind: 'ftps', host: 'files.example', port: 990, user: null, path: '/pub' },
    ],
    ['vnc://10.0.0.9:5901', { kind: 'vnc', host: '10.0.0.9', port: 5901, user: null, path: '' }],
    ['vnc://10.0.0.9:1', { kind: 'vnc', host: '10.0.0.9', port: 1, user: null, path: '' }],
    ['http://10.0.0.1', { kind: 'http', host: '10.0.0.1', port: 80, user: null, path: '/' }],
    [
      'https://api.example:8443/v1/items',
      { kind: 'https', host: 'api.example', port: 8443, user: null, path: '/v1/items' },
    ],
    ['ssh://[FE80::1]:2200', { kind: 'ssh', host: 'fe80::1', port: 2200, user: null, path: '' }],
    [
      'ssh://[::ffff:10.0.0.1]',
      { kind: 'ssh', host: '::ffff:10.0.0.1', port: 22, user: null, path: '' },
    ],
    ['me@host', { kind: 'ssh', host: 'host', port: 22, user: 'me', path: '' }],
    ['me@::1', { kind: 'ssh', host: '::1', port: 22, user: 'me', path: '' }],
    [
      'ssh://bücher.example',
      { kind: 'ssh', host: 'xn--bcher-kva.example', port: 22, user: null, path: '' },
    ],
  ])('parses %s', (text, address) => {
    expect(parsed(text).address).toEqual(address);
  });

  it('uses the given kind for a bare host and refuses one without', () => {
    expect(parsed('nas.local:2121', 'ftp').address).toEqual({
      kind: 'ftp',
      host: 'nas.local',
      port: 2121,
      user: null,
      path: '',
    });
    expect(parseAddress('nas.local')).toEqual({ ok: false, error: 'kind' });
  });

  it.each<[string, LinkParseError]>([
    ['', 'empty'],
    [`ssh://${'a'.repeat(LINK_ADDRESS_MAX)}`, 'too-long'],
    ['ssh://host\n', 'control'],
    ['ssh://host\u0000', 'control'],
    ['ssh://ho​st', 'control'],
    ['ssh://host‮', 'control'],
    ['ssh://ho st', 'space'],
    ['ssh://host ', 'space'],
    ['ssh://host\\@evil', 'backslash'],
    ['ssh:\\\\host', 'backslash'],
    ['ssh://%68ost', 'percent'],
    ['ssh://host%2eevil', 'percent'],
    ['ssh://[fe80::1%25eth0]', 'percent'],
    ['javascript://alert(1)', 'scheme'],
    ['file:///etc/passwd', 'scheme'],
    ['rdp://host', 'scheme'],
    ['telnet://host', 'scheme'],
    ['1ssh://host', 'scheme'],
    ['ssh://-oProxyCommand=evil@host', 'user'],
    ['-oProxyCommand=evil@host', 'user'],
    ['ssh://a;b@host', 'user'],
    ['ssh://-host', 'host'],
    ['ssh://host-', 'host'],
    ['ssh://', 'host'],
    ['ssh://:22', 'host'],
    ['ssh://me@', 'host'],
    ['ssh://host..example', 'host'],
    ['ssh://host.', 'host'],
    ['ssh://0x7f000001', 'host'],
    ['ssh://2130706433', 'host'],
    ['ssh://127.1', 'host'],
    ['ssh://0177.0.0.1', 'host'],
    ['ssh://256.0.0.1', 'host'],
    ['ssh://１２７.０.０.１', 'host'],
    ['ssh://[::1', 'host'],
    ['ssh://[::1]x', 'host'],
    ['ssh://[1:2:3:4:5:6:7:8:9]', 'host'],
    ['ssh://fe80::1', 'host'],
    ['ssh://a_b$c', 'host'],
    ['ssh://host:0', 'port'],
    ['ssh://host:65536', 'port'],
    ['ssh://host:', 'port'],
    ['ssh://host:22a', 'port'],
    ['ssh://host:-1', 'port'],
    ['ssh://host:000022', 'port'],
    ['ssh://host/etc', 'path'],
    ['sftp://host/a%2fb', 'path'],
    ['host/path', 'path'],
    ['ssh://host?x=1', 'query'],
    ['ftp://host#frag', 'query'],
    ['me@host?x', 'query'],
  ])('refuses %j with %s', (text, error) => {
    expect(parseAddress(text)).toEqual({ ok: false, error });
  });

  it('strips a password and says so', () => {
    const result = parsed('ssh://me:hunter2@host');
    expect(result.address.user).toBe('me');
    expect(result.credentialsStripped).toBe(true);
    expect(JSON.stringify(result)).not.toContain('hunter2');
    expect(parsed('me:hunter2@host').credentialsStripped).toBe(true);
    expect(parsed('vnc://:hunter2@host').credentialsStripped).toBe(true);
    expect(parsed('ssh://me@host').credentialsStripped).toBe(false);
  });

  it('keeps only scheme, host, port and path of a web address', () => {
    const result = parsed('https://user:pw@api.example/v1?api_key=SECRET#top');
    expect(result.address).toEqual({
      kind: 'https',
      host: 'api.example',
      port: 443,
      user: null,
      path: '/v1',
    });
    expect(result.credentialsStripped).toBe(true);
    expect(result.queryDropped).toBe(true);
    expect(formatAddress(result.address)).toBe('https://api.example/v1');
  });

  it('drops a user name on a VNC address', () => {
    expect(parsed('vnc://me@host').address.user).toBeNull();
  });
});

describe('formatAddress', () => {
  it.each([
    'ssh://host',
    'ssh://me@host:2222',
    'ssh://[fe80::1]:2200',
    'sftp://me@host/var/log',
    'ftps://host:990',
    'vnc://10.0.0.9:5901',
    'http://10.0.0.1/',
    'https://api.example:8443/v1/items',
  ])('round-trips %s', (text) => {
    const address = parsed(text).address;
    expect(formatAddress(address)).toBe(text);
    expect(linkAddressSchema.safeParse(address).success).toBe(true);
  });

  it('refuses a non-canonical address in the schema', () => {
    const base = parsed('ssh://host').address;
    expect(linkAddressSchema.safeParse({ ...base, host: 'HOST' }).success).toBe(false);
    expect(linkAddressSchema.safeParse({ ...base, host: '127.1' }).success).toBe(false);
    expect(linkAddressSchema.safeParse({ ...base, user: '-oX' }).success).toBe(false);
    expect(linkAddressSchema.safeParse({ ...base, path: '/x' }).success).toBe(false);
    expect(linkAddressSchema.safeParse({ ...base, extra: 1 }).success).toBe(false);
  });
});

describe('ftpsSecurity', () => {
  it('is implicit only on port 990', () => {
    expect(ftpsSecurity(parsed('ftp://host').address)).toBe('none');
    expect(ftpsSecurity(parsed('ftps://host').address)).toBe('explicit');
    expect(ftpsSecurity(parsed('ftps://host:990').address)).toBe('implicit');
  });
});

describe('linkFromInit', () => {
  it('reads only a resolved address', () => {
    const address = parsed('ssh://host').address;
    const link = {
      ok: true as const,
      address,
      text: 'ssh://host',
      credentialsStripped: false,
      queryDropped: false,
      session: null,
      tunnel: null,
    };
    expect(linkFromInit({ link })).toEqual(link);
    expect(linkFromInit({ link: { ok: false, error: 'host' } })).toBeNull();
    expect(linkFromInit({ target: { host: 'h' } })).toBeNull();
    expect(linkFromInit(undefined)).toBeNull();
  });
});
