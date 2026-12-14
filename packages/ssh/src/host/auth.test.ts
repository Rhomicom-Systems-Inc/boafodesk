import { generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { HopAuthenticator, type AuthDeps } from './auth';
import type { HopPlan, Question } from './protocol';

const hop: HopPlan = {
  label: 'me@box:22',
  host: 'box',
  port: 22,
  username: 'me',
  identityFiles: [],
  canSave: false,
};

function authenticator(plan: HopPlan) {
  const questions: Question[] = [];
  const deps: AuthDeps = {
    ask: (question) => {
      questions.push(question);
      return Promise.resolve({
        requestId: `r${questions.length}`,
        reply: { kind: 'secret', value: 'typed', save: false },
      });
    },
    secretOk: () => undefined,
    readFile: () => Promise.reject(new Error('no files')),
    notice: () => undefined,
    hostKeyChecked: () => true,
  };
  const auth = new HopAuthenticator(plan, deps);
  const next = () =>
    new Promise<unknown>((resolve) => {
      auth.handler(['password'], false, resolve as never);
    });
  return { questions, next };
}

describe('HopAuthenticator password prompts', () => {
  it('marks every prompt after the first as a retry', async () => {
    const { questions, next } = authenticator(hop);
    await next(); // none
    await next();
    await next();
    expect(questions).toEqual([
      { kind: 'password', retry: false },
      { kind: 'password', retry: true },
    ]);
  });

  it('marks the first prompt as a retry when the saved password was refused', async () => {
    const { questions, next } = authenticator({ ...hop, password: 'saved' });
    await next(); // none
    await expect(next()).resolves.toMatchObject({ type: 'password', password: 'saved' });
    await next();
    expect(questions).toEqual([{ kind: 'password', retry: true }]);
  });
});

type KeyType = 'rsa' | 'ec' | 'ed25519';

/** A test-only PKCS#8 key, as openssl genpkey writes it. */
function pkcs8Key(type: KeyType, passphrase?: string): Buffer {
  const privateKeyEncoding = {
    type: 'pkcs8' as const,
    format: 'pem' as const,
    ...(passphrase !== undefined ? { cipher: 'aes-256-cbc', passphrase } : {}),
  };
  const publicKeyEncoding = { type: 'spki' as const, format: 'pem' as const };
  const pair =
    type === 'rsa'
      ? generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding, publicKeyEncoding })
      : type === 'ec'
        ? generateKeyPairSync('ec', { namedCurve: 'P-256', privateKeyEncoding, publicKeyEncoding })
        : generateKeyPairSync('ed25519', { privateKeyEncoding, publicKeyEncoding });
  return Buffer.from(pair.privateKey);
}

type Method = { type: string; key?: { type: string } } | false;

function keyAuthenticator(
  plan: Partial<HopPlan>,
  files: Record<string, Buffer>,
  passphrases: string[] = [],
) {
  const questions: Question[] = [];
  const notices: string[] = [];
  const confirmed: string[] = [];
  const deps: AuthDeps = {
    ask: (question) => {
      questions.push(question);
      const value = passphrases.shift();
      return Promise.resolve({
        requestId: `r${questions.length}`,
        reply: value === undefined ? { kind: 'cancel' } : { kind: 'secret', value, save: false },
      });
    },
    secretOk: (requestId) => confirmed.push(requestId),
    readFile: (path) => {
      const data = files[path];
      return data ? Promise.resolve(data) : Promise.reject(new Error('ENOENT'));
    },
    notice: (message) => notices.push(message),
    hostKeyChecked: () => true,
  };
  const auth = new HopAuthenticator({ ...hop, ...plan }, deps);
  const next = () =>
    new Promise<Method>((resolve) => {
      auth.handler(['publickey'], false, resolve as never);
    });
  const order = async (count: number): Promise<string[]> => {
    const types: string[] = [];
    for (let i = 0; i < count; i++) {
      const method = await next();
      types.push(method ? method.type : 'end');
    }
    return types;
  };
  return { questions, notices, confirmed, next, order };
}

describe('HopAuthenticator key files', () => {
  it.each(['rsa', 'ec', 'ed25519'] as const)('loads a PKCS#8 %s key', async (type) => {
    const { next, notices } = keyAuthenticator(
      { identityFiles: ['/k.pem'] },
      { '/k.pem': pkcs8Key(type) },
    );
    await next(); // none
    const method = await next();
    expect(notices).toEqual([]);
    const expected = { rsa: 'ssh-rsa', ec: 'ecdsa-sha2-nistp256', ed25519: 'ssh-ed25519' }[type];
    expect(method).toMatchObject({ type: 'publickey', key: { type: expected } });
  });

  it('decrypts an encrypted PKCS#8 key with the saved passphrase without asking', async () => {
    const { next, questions } = keyAuthenticator(
      { identityFiles: ['/k.pem'], passphrase: 'saved' },
      { '/k.pem': pkcs8Key('ed25519', 'saved') },
    );
    await next();
    await expect(next()).resolves.toMatchObject({ type: 'publickey' });
    expect(questions).toEqual([]);
  });

  it('asks for the passphrase of an encrypted PKCS#8 key and gives up after three wrong ones', async () => {
    const right = keyAuthenticator(
      { identityFiles: ['/k.pem'], passphrase: 'stale' },
      { '/k.pem': pkcs8Key('rsa', 'pw') },
      ['wrong', 'pw'],
    );
    await right.next();
    await expect(right.next()).resolves.toMatchObject({ type: 'publickey' });
    expect(right.questions).toEqual([
      { kind: 'passphrase', keyPath: '/k.pem' },
      { kind: 'passphrase', keyPath: '/k.pem' },
    ]);
    expect(right.confirmed).toEqual(['r2']);

    const wrong = keyAuthenticator(
      { identityFiles: ['/k.pem'] },
      { '/k.pem': pkcs8Key('ec', 'pw') },
      ['a', 'b', 'c'],
    );
    await wrong.next();
    await expect(wrong.next()).resolves.toBe(false);
    expect(wrong.questions).toHaveLength(3);
    expect(wrong.notices).toEqual(['Wrong passphrase for /k.pem']);
  });

  it('explains how to convert a PuTTY key it cannot read', async () => {
    const ppk = Buffer.from('PuTTY-User-Key-File-3: ssh-ed25519\r\nEncryption: none\r\n');
    const { next, notices } = keyAuthenticator({ identityFiles: ['/k.ppk'] }, { '/k.ppk': ppk });
    await next();
    await expect(next()).resolves.toBe(false);
    expect(notices).toEqual([
      'Cannot use key /k.ppk: this PuTTY key format is not supported. In PuTTYgen, choose Conversions > Export OpenSSH key and use that file.',
    ]);
  });

  it('reports a key file that cannot be read', async () => {
    const { next, notices } = keyAuthenticator({ identityFiles: ['/missing.pem'] }, {});
    await next();
    await next();
    expect(notices).toEqual(['Cannot read key /missing.pem: ENOENT']);
  });

  it('tries a key file the user named before the agent, and other keys after it', async () => {
    const files = { '/named.pem': pkcs8Key('ed25519'), '/default': pkcs8Key('ed25519') };
    const named = keyAuthenticator(
      { identityFiles: ['/named.pem', '/default'], agent: 'pageant', keyFirst: true },
      files,
    );
    expect(await named.order(4)).toEqual(['none', 'publickey', 'agent', 'publickey']);

    const usual = keyAuthenticator({ identityFiles: ['/default'], agent: 'pageant' }, files);
    expect(await usual.order(3)).toEqual(['none', 'agent', 'publickey']);
  });
});
