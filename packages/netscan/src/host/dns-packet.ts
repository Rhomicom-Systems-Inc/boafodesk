import { formatIpv4 } from '../shared/ipv4';
import { cleanText } from '../shared/text';

export { cleanText };

/**
 * The small part of the DNS message format the scanner needs: a PTR query
 * and reading names out of replies, for mDNS and NetBIOS. Replies come from
 * devices on the network, so every read is bounds-checked, names are capped
 * and compression pointers may only point backwards, a few times at most.
 * Decoders return null for anything malformed; they never throw.
 */

/** Largest reply read at all: mDNS replies fit in 9000 bytes. */
export const MAX_PACKET_BYTES = 9000;
/** A name on the wire is at most 255 bytes, a label 63. */
const MAX_NAME_BYTES = 255;
const MAX_LABEL_BYTES = 63;
const MAX_POINTER_JUMPS = 16;
/** Records looked at in one reply. Real answers to one question have a handful. */
const MAX_RECORDS = 64;

export const TYPE_PTR = 12;
export const CLASS_IN = 1;
/** Top bit of the class in an mDNS question: please answer by unicast. */
export const UNICAST_RESPONSE_BIT = 0x8000;

class Malformed extends Error {}

/** Reads a buffer, failing on any access past its end. */
export class PacketReader {
  constructor(
    readonly buffer: Uint8Array,
    public offset = 0,
  ) {}

  u8(): number {
    const value = this.buffer[this.offset];
    if (value === undefined) throw new Malformed('past end');
    this.offset += 1;
    return value;
  }

  u16(): number {
    return this.u8() * 256 + this.u8();
  }

  u32(): number {
    return this.u16() * 65536 + this.u16();
  }

  bytes(length: number): Uint8Array {
    if (length < 0 || this.offset + length > this.buffer.length) throw new Malformed('past end');
    const slice = this.buffer.subarray(this.offset, this.offset + length);
    this.offset += length;
    return slice;
  }

  skip(length: number): void {
    this.bytes(length);
  }

  /** A possibly compressed name, as raw labels. Leaves the offset after the name. */
  name(): Uint8Array[] {
    const labels: Uint8Array[] = [];
    let position = this.offset;
    let resumeAt: number | null = null;
    let jumps = 0;
    let wireBytes = 1;
    for (;;) {
      const length = this.buffer[position];
      if (length === undefined) throw new Malformed('name past end');
      if (length === 0) {
        position += 1;
        break;
      }
      if ((length & 0xc0) === 0xc0) {
        const low = this.buffer[position + 1];
        if (low === undefined) throw new Malformed('pointer past end');
        const target = ((length & 0x3f) << 8) | low;
        // Only backwards, so a chain of pointers always ends.
        if (target >= position || (jumps += 1) > MAX_POINTER_JUMPS) {
          throw new Malformed('bad pointer');
        }
        resumeAt ??= position + 2;
        position = target;
        continue;
      }
      if (length > MAX_LABEL_BYTES) throw new Malformed('bad label');
      wireBytes += length + 1;
      if (wireBytes > MAX_NAME_BYTES) throw new Malformed('name too long');
      const start = position + 1;
      if (start + length > this.buffer.length) throw new Malformed('label past end');
      labels.push(this.buffer.subarray(start, start + length));
      position = start + length;
    }
    this.offset = resumeAt ?? position;
    return labels;
  }
}

/** Runs a decoder, turning any bounds failure into null. */
export function safeDecode<T>(decode: () => T | null): T | null {
  try {
    return decode();
  } catch (error) {
    if (error instanceof Malformed) return null;
    throw error;
  }
}

const decoder = new TextDecoder('utf-8', { fatal: false });

/** Labels joined with dots, cleaned, at most 255 characters. Null when nothing is left. */
export function labelsToName(labels: readonly Uint8Array[]): string | null {
  return cleanText(labels.map((label) => decoder.decode(label)).join('.'), 255);
}

const lowerAscii = (label: Uint8Array): string =>
  Array.from(label, (byte) =>
    String.fromCharCode(byte >= 65 && byte <= 90 ? byte + 32 : byte),
  ).join('');

const sameName = (a: readonly Uint8Array[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((label, index) => lowerAscii(label) === b[index]);

/** "4.3.2.1.in-addr.arpa" for 1.2.3.4, as lowercase labels. */
export function reverseLabels(address: number): string[] {
  return [...formatIpv4(address).split('.').reverse(), 'in-addr', 'arpa'];
}

function encodeLabels(labels: readonly string[]): Uint8Array {
  const parts: number[] = [];
  for (const label of labels) {
    const bytes = new TextEncoder().encode(label);
    if (bytes.length === 0 || bytes.length > MAX_LABEL_BYTES) throw new Error('Bad DNS label');
    parts.push(bytes.length, ...bytes);
  }
  parts.push(0);
  return Uint8Array.from(parts);
}

/** A query with one question. `unicastResponse` sets the mDNS QU bit. */
export function encodeQuery(
  id: number,
  labels: readonly string[],
  type: number,
  unicastResponse: boolean,
): Uint8Array {
  const name = encodeLabels(labels);
  const packet = new Uint8Array(12 + name.length + 4);
  const view = new DataView(packet.buffer);
  view.setUint16(0, id & 0xffff);
  view.setUint16(4, 1);
  packet.set(name, 12);
  view.setUint16(12 + name.length, type);
  view.setUint16(14 + name.length, CLASS_IN | (unicastResponse ? UNICAST_RESPONSE_BIT : 0));
  return packet;
}

export interface ResourceRecord {
  readonly name: Uint8Array[];
  readonly type: number;
  /** Offset of the record data in the packet, so names inside it can use compression. */
  readonly dataOffset: number;
  readonly dataLength: number;
}

export interface DnsResponse {
  readonly id: number;
  readonly records: readonly ResourceRecord[];
}

/**
 * Reads a response's header and its answer, authority and additional
 * records (at most MAX_RECORDS in all). Null when it is not a response or is malformed.
 */
export function decodeResponse(packet: Uint8Array): DnsResponse | null {
  if (packet.length > MAX_PACKET_BYTES) return null;
  return safeDecode(() => {
    const reader = new PacketReader(packet);
    const id = reader.u16();
    const flags = reader.u16();
    if ((flags & 0x8000) === 0) return null;
    const questions = reader.u16();
    const recordCount = reader.u16() + reader.u16() + reader.u16();
    if (questions > MAX_RECORDS) return null;
    for (let index = 0; index < questions; index += 1) {
      reader.name();
      reader.skip(4);
    }
    const records: ResourceRecord[] = [];
    for (let index = 0; index < Math.min(recordCount, MAX_RECORDS); index += 1) {
      const name = reader.name();
      const type = reader.u16();
      reader.skip(6);
      const dataLength = reader.u16();
      const dataOffset = reader.offset;
      reader.skip(dataLength);
      records.push({ name, type, dataOffset, dataLength });
    }
    return { id, records };
  });
}

/**
 * The PTR target for `question` in a response, cleaned, or null. A name
 * inside the data must end within the record.
 */
export function decodePtrAnswer(packet: Uint8Array, question: readonly string[]): string | null {
  const response = decodeResponse(packet);
  if (!response) return null;
  for (const record of response.records) {
    if (record.type !== TYPE_PTR || !sameName(record.name, question)) continue;
    const name = safeDecode(() => {
      const reader = new PacketReader(packet, record.dataOffset);
      const labels = reader.name();
      if (reader.offset > record.dataOffset + record.dataLength) return null;
      return labelsToName(labels);
    });
    if (name !== null) return name;
  }
  return null;
}
