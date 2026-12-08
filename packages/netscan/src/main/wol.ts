import { createSocket } from 'node:dgram';
import { formatIpv4 } from '../shared/ipv4';

export const WOL_PORT = 9;

/** Six 0xff bytes, then the MAC sixteen times. */
export function magicPacket(mac: string): Uint8Array {
  const bytes = mac.split(':').map((part) => Number.parseInt(part, 16));
  if (
    bytes.length !== 6 ||
    bytes.some((byte) => !Number.isInteger(byte) || byte < 0 || byte > 255)
  ) {
    throw new Error('Not a MAC address');
  }
  const packet = new Uint8Array(6 + 16 * 6).fill(0xff, 0, 6);
  for (let copy = 0; copy < 16; copy += 1) packet.set(bytes, 6 + copy * 6);
  return packet;
}

export type SendBroadcast = (packet: Uint8Array, address: number, port: number) => Promise<void>;

/** Sends one UDP datagram to a broadcast address from an ephemeral port. */
export const sendBroadcast: SendBroadcast = (packet, address, port) =>
  new Promise((resolve, reject) => {
    const socket = createSocket('udp4');
    const fail = (error: Error): void => {
      socket.close();
      reject(error);
    };
    socket.once('error', fail);
    socket.bind(0, () => {
      try {
        socket.setBroadcast(true);
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)));
        return;
      }
      socket.send(packet, port, formatIpv4(address), (error) => {
        if (error) {
          fail(error);
          return;
        }
        socket.close();
        resolve();
      });
    });
  });

/**
 * Sends the magic packet for `mac` to `broadcast`, or to every local
 * broadcast address when it is absent. Refuses any address that is not the
 * broadcast address of a local subnet.
 */
export async function wake(
  mac: string,
  broadcast: number | null,
  localBroadcasts: readonly number[],
  send: SendBroadcast = sendBroadcast,
): Promise<void> {
  if (broadcast !== null && !localBroadcasts.includes(broadcast)) {
    throw new Error(`${formatIpv4(broadcast)} is not the broadcast address of a local subnet`);
  }
  const targets = broadcast === null ? localBroadcasts : [broadcast];
  if (targets.length === 0) throw new Error('No local network to send the wake-up packet to');
  const packet = magicPacket(mac);
  for (const target of targets) await send(packet, target, WOL_PORT);
}
