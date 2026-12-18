import { randomBytes } from 'node:crypto';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import { vncAuthResponse, vncPasswordKey } from '../host/des';

/**
 * An in-process VNC (RFB) server for tests. It speaks the server side of
 * versions 3.3, 3.7 and 3.8 with the security types None and VNC
 * Authentication (checked with real DES), sends a ServerInit, and records
 * every client message after that, framed by type. It sends nothing on its
 * own after ServerInit: tests push updates with the helpers.
 */

export interface RfbStubOptions {
  /** VNC password. null or absent: no password (security type None). */
  password?: string | null;
  /** Security types offered, in order. Default: [2] with a password, else [1]. In 3.3 the first is used. */
  securityTypes?: number[];
  /** Version in the banner, such as "003.008" (default) or "003.003". */
  version?: string;
  width: number;
  height: number;
  name: string;
  /**
   * True: when the client's SetEncodings lists the extended clipboard, the
   * server answers with an extended clipboard capabilities message, as
   * servers that support it do.
   */
  offerExtended?: boolean;
  /**
   * How a client is refused while another one is connected. "close": the
   * connection closes after the version exchange. "reason": the server sends
   * an empty security list with the reason "Too many connections". Default:
   * more clients are accepted.
   */
  refuseSecondClient?: 'close' | 'reason';
  /**
   * How long the server keeps counting a viewer after its connection closed,
   * as a busy server may. Default: it stops at once.
   */
  forgetViewerAfterMs?: number;
}

export type RfbClientMessageKind =
  | 'SetPixelFormat'
  | 'SetEncodings'
  | 'FramebufferUpdateRequest'
  | 'KeyEvent'
  | 'PointerEvent'
  | 'ClientCutText'
  | 'EnableContinuousUpdates'
  | 'Fence'
  | 'Xvp'
  | 'SetDesktopSize'
  | 'QemuKeyEvent'
  | 'Unknown';

export interface RfbClientMessage {
  kind: RfbClientMessageKind;
  /** The whole message as sent. For Unknown: every byte left in the buffer; the client is then dropped. */
  bytes: Uint8Array;
  /** Which connection sent it: 1 for the first one the stub accepted, and so on. */
  client: number;
}

export interface RfbStub {
  readonly host: string;
  readonly port: number;
  /** Client messages after ServerInit, in arrival order. */
  readonly messages: readonly RfbClientMessage[];
  /** Results of each VNC Authentication attempt: true when the password matched. */
  readonly authAttempts: readonly boolean[];
  /** Connections open now. */
  readonly clientCount: number;
  /** Connections accepted since start. */
  readonly connectionCount: number;
  /** Connections open now that got their ServerInit. */
  readonly signedInCount: number;
  /** Resolves once `predicate` is true, checking every 10 ms. Rejects after `timeoutMs` (default 5000). */
  waitFor(predicate: () => boolean, timeoutMs?: number): Promise<void>;
  /**
   * Sends a Raw FramebufferUpdate (32 bits per pixel) to every signed-in
   * client. `pixels` holds 4 bytes per pixel in the order the client asked
   * for (noVNC: red, green, blue, unused). Default: mid grey.
   */
  sendFramebufferUpdate(
    rect?: { x: number; y: number; width: number; height: number },
    pixels?: Uint8Array,
  ): void;
  /** Sends ServerCutText (Latin-1) to every signed-in client. */
  sendCutText(text: string): void;
  /** Sends a RichCursor (-239) pseudo-encoding update to every signed-in client. */
  sendCursorUpdate(
    width: number,
    height: number,
    hotX: number,
    hotY: number,
    pixels?: Uint8Array,
    mask?: Uint8Array,
  ): void;
  /** Changes the password for later sign-ins. */
  setPassword(password: string | null): void;
  /** Drops every client connection. */
  disconnectAll(): void;
  close(): Promise<void>;
}

const EXTENDED_CLIPBOARD = -1063131698;

const KINDS: Readonly<Record<number, RfbClientMessageKind>> = {
  0: 'SetPixelFormat',
  2: 'SetEncodings',
  3: 'FramebufferUpdateRequest',
  4: 'KeyEvent',
  5: 'PointerEvent',
  6: 'ClientCutText',
  150: 'EnableContinuousUpdates',
  248: 'Fence',
  250: 'Xvp',
  251: 'SetDesktopSize',
  255: 'QemuKeyEvent',
};

/** Size of the client message at the start of `b`, null if more bytes are needed, -1 if unknown. */
function clientMessageSize(b: Buffer): number | null {
  if (b.length < 1) return null;
  const fixed: Record<number, number> = { 0: 20, 3: 10, 4: 8, 5: 6, 150: 10, 250: 4, 255: 12 };
  let size: number | undefined = fixed[b[0]!];
  if (size === undefined) {
    if (b[0] === 2) size = b.length < 4 ? undefined : 4 + 4 * b.readUInt16BE(2);
    else if (b[0] === 6) size = b.length < 8 ? undefined : 8 + Math.abs(b.readInt32BE(4));
    else if (b[0] === 248) size = b.length < 9 ? undefined : 9 + b[8]!;
    else if (b[0] === 251) size = b.length < 8 ? undefined : 8 + 16 * b[6]!;
    else return -1;
    if (size === undefined) return null;
  }
  return b.length >= size ? size : null;
}

/** Reads a socket as a byte stream for the handshake. */
class SocketReader {
  private buffer = Buffer.alloc(0);
  private waiter: (() => void) | null = null;
  private ended = false;
  onMessageBytes: (() => void) | null = null;

  constructor(socket: Socket) {
    socket.on('data', (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.waiter?.();
      this.onMessageBytes?.();
    });
    socket.on('close', () => {
      this.ended = true;
      this.waiter?.();
    });
  }

  async read(size: number): Promise<Buffer> {
    while (this.buffer.length < size) {
      if (this.ended) throw new Error('closed');
      await new Promise<void>((resolve) => {
        this.waiter = resolve;
      });
      this.waiter = null;
    }
    const out = this.buffer.subarray(0, size);
    this.buffer = this.buffer.subarray(size);
    return out;
  }

  take(size: number): Buffer {
    const out = this.buffer.subarray(0, size);
    this.buffer = this.buffer.subarray(size);
    return out;
  }

  get pending(): Buffer {
    return this.buffer;
  }
}

function u32(value: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(value >>> 0, 0);
  return b;
}

function text(value: string): Buffer {
  const body = Buffer.from(value, 'utf8');
  return Buffer.concat([u32(body.length), body]);
}

/** Starts the stub on 127.0.0.1 on a free port. */
export async function startRfbStub(options: RfbStubOptions): Promise<RfbStub> {
  let password = options.password ?? null;
  const securityTypes = options.securityTypes ?? [password === null ? 1 : 2];
  const version = options.version ?? '003.008';
  const messages: RfbClientMessage[] = [];
  const authAttempts: boolean[] = [];
  const sockets = new Set<Socket>();
  const signedIn = new Set<Socket>();
  let connectionCount = 0;

  function serverInit(): Buffer {
    const head = Buffer.alloc(20);
    head.writeUInt16BE(options.width, 0);
    head.writeUInt16BE(options.height, 2);
    // 32 bits per pixel, depth 24, little endian, true colour, 255 max, shifts 16, 8, 0.
    Buffer.from([32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0, 0, 0, 0]).copy(head, 4);
    return Buffer.concat([head, text(options.name)]);
  }

  async function handshake(socket: Socket, reader: SocketReader, client: number): Promise<void> {
    const refuse = options.refuseSecondClient !== undefined && signedIn.size > 0;
    socket.write(`RFB ${version}\n`);
    const clientVersion = (await reader.read(12)).toString('latin1');
    if (refuse && options.refuseSecondClient === 'close') {
      socket.destroy();
      return;
    }
    const is33 = clientVersion === 'RFB 003.003\n';
    const is38 = clientVersion === 'RFB 003.008\n';
    if (refuse) {
      socket.write(Buffer.concat([is33 ? u32(0) : Buffer.from([0]), text('Too many connections')]));
      socket.end();
      return;
    }
    let chosen: number;
    if (is33) {
      chosen = securityTypes[0] ?? 1;
      socket.write(u32(chosen));
    } else {
      socket.write(Buffer.from([securityTypes.length, ...securityTypes]));
      chosen = (await reader.read(1))[0]!;
      if (!securityTypes.includes(chosen)) {
        socket.destroy();
        return;
      }
    }
    if (chosen === 2) {
      const challenge = randomBytes(16);
      socket.write(challenge);
      const response = await reader.read(16);
      const ok = vncAuthResponse(challenge, vncPasswordKey(password ?? '')).equals(response);
      authAttempts.push(ok);
      if (!ok) {
        socket.write(
          Buffer.concat([u32(1), is38 ? text('Authentication failed') : Buffer.alloc(0)]),
        );
        socket.end();
        return;
      }
      socket.write(u32(0));
    } else if (chosen === 1) {
      if (is38) socket.write(u32(0));
    } else {
      socket.destroy();
      return;
    }
    await reader.read(1);
    socket.write(serverInit());
    signedIn.add(socket);
    const parse = (): void => {
      for (;;) {
        const size = clientMessageSize(reader.pending);
        if (size === null) return;
        if (size === -1) {
          messages.push({ kind: 'Unknown', bytes: Uint8Array.from(reader.pending), client });
          socket.destroy();
          return;
        }
        const bytes = Uint8Array.from(reader.take(size));
        const kind = KINDS[bytes[0]!]!;
        messages.push({ kind, bytes, client });
        if (kind === 'SetEncodings' && options.offerExtended) {
          const view = Buffer.from(bytes);
          for (let i = 4; i < view.length; i += 4) {
            if (view.readInt32BE(i) === EXTENDED_CLIPBOARD) {
              // Capabilities: text only, up to 1 MiB.
              const caps = Buffer.concat([u32(0x01000001), u32(1024 * 1024)]);
              const head = Buffer.from([3, 0, 0, 0, 0, 0, 0, 0]);
              head.writeInt32BE(-caps.length, 4);
              socket.write(Buffer.concat([head, caps]));
            }
          }
        }
      }
    };
    reader.onMessageBytes = parse;
    parse();
  }

  const server = createServer((socket) => {
    connectionCount += 1;
    const client = connectionCount;
    sockets.add(socket);
    socket.on('close', () => {
      sockets.delete(socket);
      const forget = options.forgetViewerAfterMs;
      if (forget === undefined) signedIn.delete(socket);
      else setTimeout(() => signedIn.delete(socket), forget);
    });
    socket.on('error', () => socket.destroy());
    const reader = new SocketReader(socket);
    handshake(socket, reader, client).catch(() => socket.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const port = (server.address() as AddressInfo).port;

  function broadcast(bytes: Buffer): void {
    for (const socket of signedIn) socket.write(bytes);
  }

  return {
    host: '127.0.0.1',
    port,
    messages,
    authAttempts,
    get clientCount() {
      return sockets.size;
    },
    get connectionCount() {
      return connectionCount;
    },
    get signedInCount() {
      return signedIn.size;
    },
    async waitFor(predicate, timeoutMs = 5000) {
      const until = Date.now() + timeoutMs;
      while (!predicate()) {
        if (Date.now() > until) throw new Error('waitFor timed out');
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    },
    sendFramebufferUpdate(
      rect = { x: 0, y: 0, width: options.width, height: options.height },
      pixels?: Uint8Array,
    ) {
      const head = Buffer.alloc(16);
      head[0] = 0;
      head.writeUInt16BE(1, 2);
      head.writeUInt16BE(rect.x, 4);
      head.writeUInt16BE(rect.y, 6);
      head.writeUInt16BE(rect.width, 8);
      head.writeUInt16BE(rect.height, 10);
      head.writeInt32BE(0, 12);
      const size = rect.width * rect.height * 4;
      if (pixels !== undefined && pixels.length !== size) {
        throw new Error(`Expected ${size} bytes of pixels, got ${pixels.length}`);
      }
      broadcast(Buffer.concat([head, pixels ?? Buffer.alloc(size, 0x7f)]));
    },
    sendCutText(value) {
      const body = Buffer.from(value, 'latin1');
      const head = Buffer.from([3, 0, 0, 0, 0, 0, 0, 0]);
      head.writeUInt32BE(body.length, 4);
      broadcast(Buffer.concat([head, body]));
    },
    sendCursorUpdate(width, height, hotX, hotY, pixels, mask) {
      const head = Buffer.alloc(16);
      head[0] = 0;
      head.writeUInt16BE(1, 2);
      head.writeUInt16BE(hotX, 4);
      head.writeUInt16BE(hotY, 6);
      head.writeUInt16BE(width, 8);
      head.writeUInt16BE(height, 10);
      head.writeInt32BE(-239, 12);
      const pixelLength = width * height * 4;
      const maskLength = Math.ceil(width / 8) * height;
      if (pixels !== undefined && pixels.length !== pixelLength) {
        throw new Error(`Expected ${pixelLength} bytes of pixels, got ${pixels.length}`);
      }
      if (mask !== undefined && mask.length !== maskLength) {
        throw new Error(`Expected ${maskLength} bytes of mask, got ${mask.length}`);
      }
      broadcast(
        Buffer.concat([
          head,
          pixels ?? Buffer.alloc(pixelLength, 0xff),
          mask ?? Buffer.alloc(maskLength, 0xff),
        ]),
      );
    },
    setPassword(value) {
      password = value;
    },
    disconnectAll() {
      for (const socket of sockets) socket.destroy();
    },
    close() {
      for (const socket of sockets) socket.destroy();
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** The same as startRfbStub. */
export const start = startRfbStub;
