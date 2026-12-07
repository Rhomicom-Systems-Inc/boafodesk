import type { Socket } from 'node:net';
import type { Duplex } from 'node:stream';

/**
 * A minimal SOCKS5 server side (RFC 1928) for dynamic forwarding: the
 * "no authentication" method and the CONNECT command, with IPv4, IPv6 and
 * domain-name addresses. Each accepted connection is opened through
 * `connect`, which in practice is an SSH direct-tcpip channel.
 */

export const REPLY = {
  succeeded: 0x00,
  generalFailure: 0x01,
  notAllowed: 0x02,
  networkUnreachable: 0x03,
  hostUnreachable: 0x04,
  connectionRefused: 0x05,
  commandNotSupported: 0x07,
  addressTypeNotSupported: 0x08,
} as const;

/** How long a client may take to send its greeting and request. */
const HANDSHAKE_TIMEOUT_MS = 30_000;

export type SocksConnect = (host: string, port: number) => Promise<Duplex>;

/** Maps a connect failure to a SOCKS reply code. SSH channel open failures carry a numeric reason. */
export function replyCodeFor(error: unknown): number {
  const reason = (error as { reason?: unknown } | null)?.reason;
  if (reason === 1) return REPLY.notAllowed;
  if (reason === 2) return REPLY.connectionRefused;
  return REPLY.generalFailure;
}

function reply(code: number): Buffer {
  // Bound address 0.0.0.0:0: clients do not need it for CONNECT.
  return Buffer.from([0x05, code, 0x00, 0x01, 0, 0, 0, 0, 0, 0]);
}

function formatIpv6(bytes: Buffer): string {
  const groups: string[] = [];
  for (let i = 0; i < 16; i += 2) groups.push(bytes.readUInt16BE(i).toString(16));
  return groups.join(':');
}

export type ParsedRequest =
  | { status: 'incomplete' }
  | { status: 'error'; code: number }
  | { status: 'connect'; host: string; port: number; consumed: number };

/** Parses a SOCKS5 request from the start of `data`. */
export function parseRequest(data: Buffer): ParsedRequest {
  if (data.length < 5) return { status: 'incomplete' };
  if (data[0] !== 0x05) return { status: 'error', code: REPLY.generalFailure };
  const command = data[1];
  const addressType = data[3];
  let host: string;
  let offset: number;
  if (addressType === 0x01) {
    if (data.length < 10) return { status: 'incomplete' };
    host = [...data.subarray(4, 8)].join('.');
    offset = 8;
  } else if (addressType === 0x04) {
    if (data.length < 22) return { status: 'incomplete' };
    host = formatIpv6(data.subarray(4, 20));
    offset = 20;
  } else if (addressType === 0x03) {
    const length = data[4] ?? 0;
    if (data.length < 5 + length + 2) return { status: 'incomplete' };
    if (length === 0) return { status: 'error', code: REPLY.generalFailure };
    host = data.subarray(5, 5 + length).toString('latin1');
    offset = 5 + length;
  } else {
    return { status: 'error', code: REPLY.addressTypeNotSupported };
  }
  if (command !== 0x01) return { status: 'error', code: REPLY.commandNotSupported };
  const port = data.readUInt16BE(offset);
  if (port === 0) return { status: 'error', code: REPLY.generalFailure };
  return { status: 'connect', host, port, consumed: offset + 2 };
}

/** Serves one SOCKS5 client on `socket`. Errors end the socket, never the process. */
export function serveSocks5(socket: Socket, connect: SocksConnect): void {
  let buffer = Buffer.alloc(0);
  let stage: 'greeting' | 'request' | 'connecting' = 'greeting';

  const timer = setTimeout(() => socket.destroy(), HANDSHAKE_TIMEOUT_MS);
  timer.unref();

  const fail = (code: number): void => {
    clearTimeout(timer);
    socket.removeListener('data', onData);
    socket.end(reply(code));
  };

  const onData = (chunk: Buffer): void => {
    buffer = Buffer.concat([buffer, chunk]);
    if (stage === 'greeting') {
      if (buffer.length < 2) return;
      if (buffer[0] !== 0x05) {
        socket.destroy();
        return;
      }
      const count = buffer[1] ?? 0;
      if (buffer.length < 2 + count) return;
      const methods = buffer.subarray(2, 2 + count);
      buffer = buffer.subarray(2 + count);
      if (!methods.includes(0x00)) {
        clearTimeout(timer);
        socket.removeListener('data', onData);
        socket.end(Buffer.from([0x05, 0xff]));
        return;
      }
      socket.write(Buffer.from([0x05, 0x00]));
      stage = 'request';
    }
    if (stage !== 'request') return;
    const request = parseRequest(buffer);
    if (request.status === 'incomplete') return;
    if (request.status === 'error') {
      fail(request.code);
      return;
    }
    stage = 'connecting';
    socket.removeListener('data', onData);
    socket.pause();
    const early = buffer.subarray(request.consumed);
    connect(request.host, request.port).then(
      (remote) => {
        clearTimeout(timer);
        if (socket.destroyed) {
          remote.destroy();
          return;
        }
        socket.write(reply(REPLY.succeeded));
        if (early.length > 0) remote.write(early);
        remote.on('error', () => socket.destroy());
        socket.on('error', () => remote.destroy());
        remote.on('close', () => socket.destroy());
        socket.on('close', () => remote.destroy());
        socket.pipe(remote).pipe(socket);
        socket.resume();
      },
      (error: unknown) => fail(replyCodeFor(error)),
    );
  };

  socket.on('data', onData);
  socket.on('error', () => {
    clearTimeout(timer);
    socket.destroy();
  });
  socket.on('close', () => clearTimeout(timer));
}
