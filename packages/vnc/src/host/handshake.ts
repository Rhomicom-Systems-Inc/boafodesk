import type { TunnelStream, VncCloseReason } from '@boafodesk/contracts';
import { MAX_FRAMEBUFFER_SIDE } from '../shared/host-protocol';
import { vncAuthResponse } from './des';

/** Most bytes a reason text or desktop name may announce. More ends the session. */
export const MAX_STRING_FIELD = 64 * 1024;
/** Longest failure text passed on to the user. */
export const MAX_REASON_CHARS = 1000;
/** Longest desktop name passed on. */
export const MAX_NAME_CHARS = 256;

const SECURITY_NONE = 1;
const SECURITY_VNC_AUTH = 2;

/** A failure text that suggests the server allows only one viewer at a time. */
const REFUSED_VIEWER = /too many|refus|reject|another|already|busy|in use/i;

/**
 * Server versions and the version the bridge answers with, as noVNC handles
 * them: 3.6 is treated as 3.3, and the later numbers some servers announce
 * speak 3.8.
 */
const VERSIONS: Readonly<Record<string, RfbVersion>> = {
  '003.003': '003.003',
  '003.006': '003.003',
  '003.007': '003.007',
  '003.008': '003.008',
  '003.889': '003.008',
  '004.000': '003.008',
  '004.001': '003.008',
  '005.000': '003.008',
};

export type RfbVersion = '003.003' | '003.007' | '003.008';

/** Why a sign-in failed, in the words of the session's closed event. */
export class HandshakeError extends Error {
  constructor(
    readonly reason: VncCloseReason,
    message: string,
    /** True when the server may have refused because another viewer is connected. */
    readonly refusedViewer = false,
  ) {
    super(message);
  }
}

/** Thrown to a reader when the server stream ended. */
export class StreamClosedError extends Error {}

/** Removes control characters and caps the length in characters. */
export function cleanText(text: string, maxChars: number): string {
  return Array.from(text.replace(/\p{Cc}/gu, ''))
    .slice(0, maxChars)
    .join('');
}

const MAX_QUEUED_TO_SERVER = 4 * 1024 * 1024;

/**
 * One TCP stream (or SSH tunnel) to a VNC server. During sign-in its bytes
 * are read with `read`; afterwards they go to the sink given to `startSink`.
 */
export class ServerLink {
  private chunks: Buffer[] = [];
  private length = 0;
  private waiter: {
    size: number;
    resolve: (bytes: Buffer) => void;
    reject: (error: Error) => void;
  } | null = null;
  private sink: ((chunk: Buffer) => void) | null = null;
  private congested = false;
  private queued = 0;
  /** True once the stream ended, from either side. */
  ended = false;
  /** True once a valid RFB banner arrived. */
  bannerSeen = false;
  /** Called once when the server side ends the stream (not after destroy). */
  onLost: (() => void) | null = null;

  constructor(readonly stream: TunnelStream) {
    stream.on('data', (chunk) => this.receive(chunk));
    stream.on('drain', () => {
      this.congested = false;
      this.queued = 0;
    });
    stream.on('error', () => this.lost());
    stream.on('end', () => this.lost());
    stream.on('close', () => this.lost());
  }

  /** Resolves with exactly `size` bytes. Rejects with StreamClosedError if the stream ends. */
  read(size: number): Promise<Buffer> {
    if (this.ended) return Promise.reject(new StreamClosedError('The stream is closed'));
    if (this.length >= size) return Promise.resolve(this.take(size));
    return new Promise((resolve, reject) => {
      this.waiter = { size, resolve, reject };
    });
  }

  /**
   * Writes to the server. Returns false when more than 4 MiB wait to be sent:
   * the server is not reading, and the caller ends the session.
   */
  write(bytes: Uint8Array): boolean {
    if (this.ended) return true;
    const flushed = this.stream.write(bytes);
    if (!flushed || this.congested) {
      this.congested = true;
      this.queued += bytes.length;
    }
    return this.queued <= MAX_QUEUED_TO_SERVER;
  }

  /** Sends what is buffered and every later chunk to `sink`. */
  startSink(sink: (chunk: Buffer) => void): void {
    this.sink = sink;
    if (this.length > 0) {
      const rest = Buffer.concat(this.chunks, this.length);
      this.chunks = [];
      this.length = 0;
      sink(rest);
    }
  }

  /** Ends the stream from this side. onLost is not called. */
  destroy(): void {
    if (this.ended) return;
    this.ended = true;
    this.onLost = null;
    this.stream.destroy();
    this.failWaiter();
  }

  private receive(chunk: Uint8Array): void {
    if (this.ended) return;
    const bytes = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    if (this.sink !== null) {
      this.sink(bytes);
      return;
    }
    this.chunks.push(bytes);
    this.length += bytes.length;
    const waiter = this.waiter;
    if (waiter !== null && this.length >= waiter.size) {
      this.waiter = null;
      waiter.resolve(this.take(waiter.size));
    }
  }

  private take(size: number): Buffer {
    const all = Buffer.concat(this.chunks, this.length);
    const rest = all.subarray(size);
    this.chunks = rest.length > 0 ? [rest] : [];
    this.length = rest.length;
    return all.subarray(0, size);
  }

  private lost(): void {
    if (this.ended) return;
    this.ended = true;
    this.stream.destroy();
    this.failWaiter();
    const onLost = this.onLost;
    this.onLost = null;
    onLost?.();
  }

  private failWaiter(): void {
    const waiter = this.waiter;
    this.waiter = null;
    waiter?.reject(new StreamClosedError('The stream is closed'));
  }
}

/** What the bridge learns while signing in, and the ServerInit it passes on to noVNC. */
export interface ServerInit {
  width: number;
  height: number;
  desktopName: string;
  /** ServerInit as noVNC gets it: the real one, with the cleaned desktop name. */
  bytes: Buffer;
}

export interface SignInHooks {
  /** The version is agreed and security negotiation starts. */
  authenticating(): void;
  /**
   * The server wants a VNC password: resolves with its 8-byte DES key, or
   * null when the user cancelled. May throw a HandshakeError.
   */
  passwordKey(): Promise<Buffer | null>;
  /** The server accepted the password. */
  passwordAccepted(): void;
}

/**
 * The client side of the RFB handshake, from the server's banner to
 * ServerInit. Supports versions 3.3, 3.7 and 3.8 and the security types None
 * and VNC Authentication. Throws HandshakeError.
 */
export async function signIn(link: ServerLink, hooks: SignInHooks): Promise<ServerInit> {
  try {
    return await negotiate(link, hooks);
  } catch (error) {
    if (!(error instanceof StreamClosedError)) throw error;
    if (!link.bannerSeen) {
      throw new HandshakeError(
        'not-vnc',
        'The server closed the connection before it answered',
        true,
      );
    }
    throw new HandshakeError('lost', 'The server closed the connection during sign-in', true);
  }
}

async function negotiate(link: ServerLink, hooks: SignInHooks): Promise<ServerInit> {
  const banner = (await link.read(12)).toString('latin1');
  const match = /^RFB (\d{3}\.\d{3})\n$/.exec(banner);
  if (match === null)
    throw new HandshakeError('not-vnc', 'The server did not answer like a VNC server');
  link.bannerSeen = true;
  const version = VERSIONS[match[1]!];
  if (version === undefined) {
    throw new HandshakeError(
      'not-vnc',
      `The server speaks RFB ${match[1]!}, which is not supported`,
    );
  }
  link.write(Buffer.from(`RFB ${version}\n`, 'latin1'));
  hooks.authenticating();

  const security = await chooseSecurity(link, version);
  if (security === SECURITY_VNC_AUTH) {
    const challenge = await link.read(16);
    const key = await hooks.passwordKey();
    if (key === null) throw new HandshakeError('closed', 'The sign-in was cancelled');
    link.write(vncAuthResponse(challenge, key));
  }
  if (version === '003.008' || security === SECURITY_VNC_AUTH) {
    const status = (await link.read(4)).readUInt32BE(0);
    if (status !== 0) {
      const reason = version === '003.008' ? await readReason(link) : '';
      const refused = security === SECURITY_NONE || REFUSED_VIEWER.test(reason);
      throw new HandshakeError('auth-failed', reason || 'The server refused the sign-in', refused);
    }
    if (security === SECURITY_VNC_AUTH) hooks.passwordAccepted();
  }

  link.write(Buffer.from([1]));
  return readServerInit(link);
}

async function chooseSecurity(link: ServerLink, version: RfbVersion): Promise<number> {
  if (version === '003.003') {
    const type = (await link.read(4)).readUInt32BE(0);
    if (type === SECURITY_NONE || type === SECURITY_VNC_AUTH) return type;
    if (type === 0) throw await refusal(link);
    throw new HandshakeError('unsupported-auth', `The server asks for sign-in method ${type}`);
  }
  const count = (await link.read(1))[0]!;
  if (count === 0) throw await refusal(link);
  const offered = [...(await link.read(count))];
  const chosen = offered.includes(SECURITY_NONE)
    ? SECURITY_NONE
    : offered.includes(SECURITY_VNC_AUTH)
      ? SECURITY_VNC_AUTH
      : null;
  if (chosen === null) {
    throw new HandshakeError(
      'unsupported-auth',
      `The server offers only sign-in methods ${offered.join(', ')}`,
    );
  }
  link.write(Buffer.from([chosen]));
  return chosen;
}

/** The server refused before sign-in, with a reason text. */
async function refusal(link: ServerLink): Promise<HandshakeError> {
  const reason = await readReason(link);
  return new HandshakeError(
    'unsupported-auth',
    reason || 'The server refused the connection',
    REFUSED_VIEWER.test(reason),
  );
}

async function readString(link: ServerLink): Promise<Buffer> {
  const size = (await link.read(4)).readUInt32BE(0);
  if (size > MAX_STRING_FIELD)
    throw new HandshakeError('not-vnc', 'The server sent a text too long');
  return size === 0 ? Buffer.alloc(0) : link.read(size);
}

async function readReason(link: ServerLink): Promise<string> {
  return cleanText((await readString(link)).toString('utf8'), MAX_REASON_CHARS);
}

async function readServerInit(link: ServerLink): Promise<ServerInit> {
  const head = await link.read(20);
  const width = head.readUInt16BE(0);
  const height = head.readUInt16BE(2);
  if (width > MAX_FRAMEBUFFER_SIDE || height > MAX_FRAMEBUFFER_SIDE) {
    throw new HandshakeError('not-vnc', 'The remote desktop is larger than this viewer supports');
  }
  const desktopName = cleanText((await readString(link)).toString('utf8'), MAX_NAME_CHARS);
  const name = Buffer.from(desktopName, 'utf8');
  const size = Buffer.alloc(4);
  size.writeUInt32BE(name.length, 0);
  return { width, height, desktopName, bytes: Buffer.concat([head, size, name]) };
}
