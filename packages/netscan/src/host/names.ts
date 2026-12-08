import { createSocket, type RemoteInfo } from 'node:dgram';
import { promises as dns } from 'node:dns';
import { randomInt } from 'node:crypto';
import { formatIpv4 } from '../shared/ipv4';
import {
  cleanText,
  decodePtrAnswer,
  encodeQuery,
  MAX_PACKET_BYTES,
  reverseLabels,
  TYPE_PTR,
} from './dns-packet';
import { decodeNodeStatus, encodeNodeStatusQuery, NETBIOS_PORT } from './netbios-packet';

export const NAME_TIMEOUT_MS = 1_500;
const MDNS_PORT = 5353;

/**
 * Sends one UDP datagram from an ephemeral port and waits for a reply that
 * comes from exactly that address and port and that `accept` reads. Replies
 * from anyone else are ignored. Null on timeout, cancel or socket error.
 */
export function udpQuery<T>(
  address: number,
  port: number,
  packet: Uint8Array,
  signal: AbortSignal,
  accept: (message: Uint8Array) => T | null,
  timeoutMs = NAME_TIMEOUT_MS,
): Promise<T | null> {
  const host = formatIpv4(address);
  return new Promise((resolve) => {
    const socket = createSocket('udp4');
    let settled = false;
    const finish = (value: T | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      socket.close();
      resolve(value);
    };
    const onAbort = (): void => finish(null);
    const timer = setTimeout(() => finish(null), timeoutMs);
    signal.addEventListener('abort', onAbort, { once: true });
    socket.on('error', () => finish(null));
    socket.on('message', (message: Buffer, remote: RemoteInfo) => {
      if (remote.address !== host || remote.port !== port) return;
      if (message.length > MAX_PACKET_BYTES) return;
      const value = accept(message);
      if (value !== null) finish(value);
    });
    socket.send(packet, port, host, (error) => {
      if (error) finish(null);
    });
  });
}

/**
 * mDNS reverse lookup sent straight to the host's port 5353, asking for a
 * unicast reply. Nothing binds port 5353 or joins the multicast group.
 */
export function mdnsName(address: number, signal: AbortSignal): Promise<string | null> {
  const question = reverseLabels(address);
  const query = encodeQuery(randomInt(0, 0x10000), question, TYPE_PTR, true);
  return udpQuery(address, MDNS_PORT, query, signal, (message) =>
    decodePtrAnswer(message, question),
  );
}

/** NetBIOS node status from an ephemeral port: the host's workstation name. */
export function netbiosName(address: number, signal: AbortSignal): Promise<string | null> {
  const id = randomInt(0, 0x10000);
  return udpQuery(address, NETBIOS_PORT, encodeNodeStatusQuery(id), signal, (message) =>
    decodeNodeStatus(message, id),
  );
}

export type NameLookup = (address: number, signal: AbortSignal) => Promise<string | null>;

/** A name a DNS server returned may hold anything; keep it only when it looks like a host name. */
export function cleanHostName(name: string): string | null {
  const clean = cleanText(name.replace(/\.$/, ''), 255);
  return clean !== null && /^[A-Za-z0-9_.-]+$/.test(clean) ? clean : null;
}

/**
 * Reverse DNS through the system's DNS servers, with one short try. Each
 * scan gets its own resolver, so cancelling the scan cancels its queries.
 */
export function createReverseDns(signal: AbortSignal): NameLookup {
  const resolver = new dns.Resolver({ timeout: NAME_TIMEOUT_MS, tries: 1 });
  signal.addEventListener('abort', () => resolver.cancel(), { once: true });
  return async (address) => {
    try {
      const names = await resolver.reverse(formatIpv4(address));
      for (const name of names) {
        const clean = cleanHostName(name);
        if (clean !== null) return clean;
      }
      return null;
    } catch (error) {
      // No PTR record, a timeout or a cancel all mean "no name"; nothing to report.
      if (error instanceof Error) return null;
      throw error;
    }
  };
}
