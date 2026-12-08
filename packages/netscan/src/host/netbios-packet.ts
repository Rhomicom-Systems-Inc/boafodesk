import { cleanText, decodeResponse, encodeQuery, PacketReader, safeDecode } from './dns-packet';

/**
 * NetBIOS node status (NBSTAT) query and reply, on the DNS message format.
 * The query asks for the wildcard name "*"; the reply lists the names the
 * host registered, each 15 characters, a suffix byte and flags.
 */

export const NETBIOS_PORT = 137;
const TYPE_NBSTAT = 0x21;
const NAME_ENTRY_BYTES = 18;
const SUFFIX_WORKSTATION = 0x00;
const GROUP_FLAG = 0x8000;

/** First-level encoding: each byte of the 16-byte name becomes two letters from A to P. */
export function encodeNetbiosName(name: Uint8Array): string {
  return Array.from(name, (byte) => String.fromCharCode(65 + (byte >> 4), 65 + (byte & 0x0f))).join(
    '',
  );
}

const WILDCARD = (() => {
  const name = new Uint8Array(16);
  name[0] = 0x2a;
  return encodeNetbiosName(name);
})();

export const encodeNodeStatusQuery = (id: number): Uint8Array =>
  encodeQuery(id, [WILDCARD], TYPE_NBSTAT, false);

/**
 * The host's own (workstation) name from a node status reply with the given
 * id, falling back to its first unique name. Null when malformed or absent.
 */
export function decodeNodeStatus(packet: Uint8Array, id: number): string | null {
  const response = decodeResponse(packet);
  if (!response || response.id !== id) return null;
  const record = response.records.find((entry) => entry.type === TYPE_NBSTAT);
  if (!record) return null;
  return safeDecode(() => {
    const reader = new PacketReader(packet, record.dataOffset);
    const count = reader.u8();
    if (1 + count * NAME_ENTRY_BYTES > record.dataLength) return null;
    let fallback: string | null = null;
    for (let index = 0; index < count; index += 1) {
      const raw = reader.bytes(15);
      const suffix = reader.u8();
      const flags = reader.u16();
      if ((flags & GROUP_FLAG) !== 0) continue;
      const name = cleanText(String.fromCharCode(...raw), 64);
      if (name === null) continue;
      if (suffix === SUFFIX_WORKSTATION) return name;
      fallback ??= name;
    }
    return fallback;
  });
}
