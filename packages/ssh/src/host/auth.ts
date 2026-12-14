import {
  utils,
  type AnyAuthMethod,
  type AuthenticationType,
  type AuthHandlerMiddleware,
  type ParsedKey,
  type Prompt,
} from 'ssh2';
import { convertPkcs8, isPkcs8, isUnsupportedPpk, Pkcs8PassphraseError } from './key-convert';
import type { HopPlan, HostReply, Question } from './protocol';

/** Tries per method that asks the user: password, passphrase, keyboard-interactive. */
const MAX_ATTEMPTS = 3;

export class AuthCancelled extends Error {
  constructor() {
    super('Cancelled');
  }
}

export interface AuthDeps {
  /** Asks main a question. Resolves with the reply and the request id it was sent under. */
  ask(question: Question): Promise<{ requestId: string; reply: HostReply }>;
  /** Tells main that the secret answered under requestId worked. */
  secretOk(requestId: string): void;
  readFile(path: string): Promise<Buffer>;
  /** Shows a non-fatal problem, such as an unreadable key file. */
  notice(message: string): void;
  /** True once this hop's host key passed the known_hosts check. */
  hostKeyChecked(): boolean;
}

type Step = 'none' | 'namedKey' | 'agent' | 'publickey' | 'savedPassword' | 'keyboard' | 'password';

const PPK_HELP =
  'this PuTTY key format is not supported. In PuTTYgen, choose Conversions > Export OpenSSH key and use that file.';

function isEncryptedKeyError(error: Error): boolean {
  return /no passphrase|encrypted/i.test(error.message);
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Parses a private key, converting a PKCS#8 key first, which ssh2 cannot read. */
function decodeKey(data: Buffer, passphrase?: string): ReturnType<typeof utils.parseKey> {
  if (!isPkcs8(data)) return utils.parseKey(data, passphrase);
  try {
    return utils.parseKey(convertPkcs8(data, passphrase));
  } catch (error) {
    // Worded to match isEncryptedKeyError, so the passphrase steps run.
    if (error instanceof Pkcs8PassphraseError) return new Error('Encrypted key needs a passphrase');
    return error instanceof Error ? error : new Error(describe(error));
  }
}

/**
 * Picks the next authentication method for one hop, in this order: none (to
 * learn what the server allows), agent, each identity file, a saved
 * password, keyboard-interactive, then a password typed by the user. A key
 * file the user named (keyFirst) goes before the agent. Every
 * question goes to main; the answer to a keyboard-interactive round is passed
 * straight back to the server.
 */
export class HopAuthenticator {
  private readonly steps: Step[];
  private keyIndex = 0;
  private keyboardAttempts = 0;
  private passwordAttempts = 0;
  /** The request id of a typed password or passphrase not yet confirmed to work. */
  private pendingSecret: { requestId: string; kind: 'password' | 'passphrase' } | null = null;
  private triedSavedPassword = false;
  cancelled = false;
  /** Set when the last method failed for a reason the user should see. */
  failure: Error | null = null;

  constructor(
    private readonly hop: HopPlan,
    private readonly deps: AuthDeps,
  ) {
    this.steps = ['none'];
    if (hop.keyFirst && hop.identityFiles.length > 0) this.steps.push('namedKey');
    if (hop.agent) this.steps.push('agent');
    if (hop.identityFiles.length > 0) this.steps.push('publickey');
    if (hop.password !== undefined) this.steps.push('savedPassword');
    this.steps.push('keyboard', 'password');
  }

  /**
   * The function to pass as ssh2's `authHandler`. ssh2 calls it with null
   * methods on the first try, and accepts `false` to stop, which its type
   * declarations leave out.
   */
  handler: AuthHandlerMiddleware = (methodsLeft, _partialSuccess, nextMethod) => {
    const next = nextMethod as (method: AnyAuthMethod | false) => void;
    this.nextMethod(methodsLeft as AuthenticationType[] | null).then(
      (method) => next(method),
      (error: unknown) => {
        if (error instanceof AuthCancelled) this.cancelled = true;
        else this.failure = error instanceof Error ? error : new Error(describe(error));
        next(false);
      },
    );
  };

  /** Called when the hop is authenticated: confirms a typed password to main. */
  succeeded(): void {
    if (this.pendingSecret?.kind === 'password') this.deps.secretOk(this.pendingSecret.requestId);
    this.pendingSecret = null;
  }

  private allowed(methodsLeft: AuthenticationType[] | null, method: AuthenticationType): boolean {
    return methodsLeft === null || methodsLeft.includes(method);
  }

  private async nextMethod(
    methodsLeft: AuthenticationType[] | null,
  ): Promise<AnyAuthMethod | false> {
    if (this.cancelled) throw new AuthCancelled();
    if (!this.deps.hostKeyChecked()) throw new Error('The host key was not verified');
    const username = this.hop.username;
    while (this.steps.length > 0) {
      const step = this.steps[0];
      switch (step) {
        case 'none':
          this.steps.shift();
          return { type: 'none', username };
        case 'namedKey': {
          this.steps.shift();
          const path = this.hop.identityFiles[0];
          if (!this.allowed(methodsLeft, 'publickey') || path === undefined) continue;
          this.keyIndex = 1;
          const key = await this.loadKey(path);
          if (key) return { type: 'publickey', username, key };
          continue;
        }
        case 'agent':
          this.steps.shift();
          if (!this.allowed(methodsLeft, 'publickey') || !this.hop.agent) continue;
          return { type: 'agent', username, agent: this.hop.agent };
        case 'publickey': {
          if (
            !this.allowed(methodsLeft, 'publickey') ||
            this.keyIndex >= this.hop.identityFiles.length
          ) {
            this.steps.shift();
            continue;
          }
          const path = this.hop.identityFiles[this.keyIndex++];
          if (path === undefined) continue;
          const key = await this.loadKey(path);
          if (key) return { type: 'publickey', username, key };
          continue;
        }
        case 'savedPassword':
          this.steps.shift();
          if (!this.allowed(methodsLeft, 'password') || this.hop.password === undefined) continue;
          this.pendingSecret = null;
          this.triedSavedPassword = true;
          return { type: 'password', username, password: this.hop.password };
        case 'keyboard':
          if (
            !this.allowed(methodsLeft, 'keyboard-interactive') ||
            this.keyboardAttempts >= MAX_ATTEMPTS
          ) {
            this.steps.shift();
            continue;
          }
          this.keyboardAttempts += 1;
          return {
            type: 'keyboard-interactive',
            username,
            prompt: (name, instructions, _lang, prompts, finish) =>
              this.keyboardRound(name, instructions, prompts, finish),
          };
        case 'password': {
          if (!this.allowed(methodsLeft, 'password') || this.passwordAttempts >= MAX_ATTEMPTS) {
            this.steps.shift();
            continue;
          }
          const retry = this.passwordAttempts > 0 || this.triedSavedPassword;
          this.passwordAttempts += 1;
          const { requestId, reply } = await this.deps.ask({ kind: 'password', retry });
          if (reply.kind !== 'secret') throw new AuthCancelled();
          this.pendingSecret = { requestId, kind: 'password' };
          return { type: 'password', username, password: reply.value };
        }
        default:
          this.steps.shift();
      }
    }
    return false;
  }

  /** Reads and decrypts one identity file. Null if it cannot be used. */
  private async loadKey(path: string): Promise<ParsedKey | null> {
    let data: Buffer;
    try {
      data = await this.deps.readFile(path);
    } catch (error) {
      this.deps.notice(`Cannot read key ${path}: ${describe(error)}`);
      return null;
    }
    if (isUnsupportedPpk(data)) {
      this.deps.notice(`Cannot use key ${path}: ${PPK_HELP}`);
      return null;
    }
    let parsed = decodeKey(data);
    if (
      parsed instanceof Error &&
      isEncryptedKeyError(parsed) &&
      this.hop.passphrase !== undefined
    ) {
      parsed = decodeKey(data, this.hop.passphrase);
    }
    for (let attempt = 0; parsed instanceof Error && isEncryptedKeyError(parsed); attempt++) {
      if (attempt >= MAX_ATTEMPTS) {
        this.deps.notice(`Wrong passphrase for ${path}`);
        return null;
      }
      const { requestId, reply } = await this.deps.ask({ kind: 'passphrase', keyPath: path });
      if (reply.kind !== 'secret') throw new AuthCancelled();
      parsed = decodeKey(data, reply.value);
      if (!(parsed instanceof Error)) this.deps.secretOk(requestId);
    }
    if (parsed instanceof Error) {
      this.deps.notice(`Cannot use key ${path}: ${parsed.message}`);
      return null;
    }
    const key = Array.isArray(parsed) ? (parsed[0] as ParsedKey | undefined) : parsed;
    if (!key || !key.isPrivateKey()) {
      this.deps.notice(`${path} is not a private key`);
      return null;
    }
    return key;
  }

  private keyboardRound(
    name: string,
    instructions: string,
    prompts: Prompt[],
    finish: (answers: string[]) => void,
  ): void {
    // Servers often end with an empty round that needs no answer from the user.
    if (prompts.length === 0 && !name && !instructions) {
      finish([]);
      return;
    }
    if (prompts.length > 16) {
      this.failure = new Error('The server asked too many questions at once');
      finish([]);
      return;
    }
    this.deps
      .ask({
        kind: 'keyboard-interactive',
        name,
        instructions,
        questions: prompts.map((p) => ({ text: p.prompt, echo: p.echo === true })),
      })
      .then(
        ({ reply }) => {
          if (reply.kind !== 'answers') {
            this.cancelled = true;
            finish([]);
            return;
          }
          finish(prompts.map((_p, i) => reply.values[i] ?? ''));
        },
        (error: unknown) => {
          this.failure = error instanceof Error ? error : new Error(describe(error));
          finish([]);
        },
      );
  }
}
