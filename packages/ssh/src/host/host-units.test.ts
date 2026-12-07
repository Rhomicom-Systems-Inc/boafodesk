import { describe, expect, it } from 'vitest';
import { keyTypeOf } from './connection';
import { expandProxyCommand, shellInvocation } from './proxy-command';
import { entryType, isSafeName, ProgressReporter } from './sftp';
import { parseRequest, REPLY, replyCodeFor } from './socks5';
import { generateHostKey } from '../main/test-support/ssh-server';

describe('parseRequest', () => {
  it('reads an IPv4 CONNECT', () => {
    const data = Buffer.from([5, 1, 0, 1, 10, 0, 0, 7, 0x1f, 0x90, 99]);
    expect(parseRequest(data)).toEqual({
      status: 'connect',
      host: '10.0.0.7',
      port: 8080,
      consumed: 10,
    });
  });

  it('reads a domain CONNECT', () => {
    const name = Buffer.from('example.org');
    const data = Buffer.concat([
      Buffer.from([5, 1, 0, 3, name.length]),
      name,
      Buffer.from([0, 80]),
    ]);
    expect(parseRequest(data)).toMatchObject({ status: 'connect', host: 'example.org', port: 80 });
  });

  it('reads an IPv6 CONNECT', () => {
    const address = Buffer.alloc(16);
    address[15] = 1;
    const data = Buffer.concat([Buffer.from([5, 1, 0, 4]), address, Buffer.from([0, 22])]);
    const parsed = parseRequest(data);
    expect(parsed.status).toBe('connect');
    expect(parsed.status === 'connect' && parsed.port).toBe(22);
    expect(parsed.status === 'connect' && parsed.host.endsWith(':1')).toBe(true);
  });

  it('waits for more bytes and rejects what it does not support', () => {
    expect(parseRequest(Buffer.from([5, 1, 0, 1, 10]))).toEqual({ status: 'incomplete' });
    expect(parseRequest(Buffer.from([5, 2, 0, 1, 1, 2, 3, 4, 0, 80]))).toEqual({
      status: 'error',
      code: REPLY.commandNotSupported,
    });
    expect(parseRequest(Buffer.from([5, 1, 0, 9, 1, 2]))).toEqual({
      status: 'error',
      code: REPLY.addressTypeNotSupported,
    });
    expect(parseRequest(Buffer.from([4, 1, 0, 1, 1, 2, 3, 4, 0, 80]))).toMatchObject({
      status: 'error',
    });
  });

  it('maps SSH channel failures to SOCKS reply codes', () => {
    expect(replyCodeFor({ reason: 1 })).toBe(REPLY.notAllowed);
    expect(replyCodeFor({ reason: 2 })).toBe(REPLY.connectionRefused);
    expect(replyCodeFor(new Error('x'))).toBe(REPLY.generalFailure);
  });
});

describe('expandProxyCommand', () => {
  it('replaces %h, %p, %r and %%', () => {
    expect(expandProxyCommand('nc %h %p -u %r 100%%', 'host.example', 2222, 'ann')).toBe(
      'nc host.example 2222 -u ann 100%',
    );
  });

  it('refuses unknown tokens', () => {
    expect(() => expandProxyCommand('nc %x', 'h', 22, 'u')).toThrow(/%x/);
  });

  it('runs the command through the platform shell', () => {
    expect(shellInvocation('nc a b', 'linux', {})).toEqual({
      file: '/bin/sh',
      args: ['-c', 'nc a b'],
      verbatim: false,
    });
    expect(shellInvocation('nc a b', 'win32', { ComSpec: 'C:\\cmd.exe' })).toEqual({
      file: 'C:\\cmd.exe',
      args: ['/d', '/s', '/c', '"nc a b"'],
      verbatim: true,
    });
  });
});

describe('keyTypeOf', () => {
  it('reads the type from a key blob', () => {
    expect(keyTypeOf(generateHostKey().blob)).toBe('ssh-ed25519');
  });

  it('rejects malformed blobs', () => {
    expect(() => keyTypeOf(new Uint8Array([0, 0]))).toThrow();
    expect(() => keyTypeOf(new Uint8Array([0, 0, 0, 200, 1]))).toThrow();
  });
});

describe('sftp helpers', () => {
  it('classifies modes', () => {
    expect(entryType(0o040755)).toBe('directory');
    expect(entryType(0o100644)).toBe('file');
    expect(entryType(0o120777)).toBe('symlink');
    expect(entryType(0o010644)).toBe('other');
  });

  it('accepts only plain names for downloaded files', () => {
    expect(isSafeName('report.txt')).toBe(true);
    for (const name of ['', '.', '..', 'a/b', 'a\\b', 'a\0b']) expect(isSafeName(name)).toBe(false);
  });

  it('throttles running progress but always sends the final state', () => {
    const sent: string[] = [];
    let now = 1000;
    const reporter = new ProgressReporter(
      { transferId: 't', connectionId: 'c', direction: 'upload' },
      (p) => sent.push(p.state),
      () => now,
    );
    reporter.running();
    reporter.running();
    now = 1150;
    reporter.running();
    reporter.finish('done');
    expect(sent).toEqual(['running', 'running', 'done']);
  });
});
