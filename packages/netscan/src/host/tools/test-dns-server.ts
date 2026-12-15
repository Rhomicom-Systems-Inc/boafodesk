import { createSocket, type Socket } from 'node:dgram';
import type { DnsRecordType } from '@boafodesk/contracts';
import { parseIpv6 } from '../../shared/ipv6';

/**
 * A small authoritative DNS server for tests, on 127.0.0.1 and a random UDP
 * port. It answers from a fixed table and nothing else. Test use only.
 */

type Data =
  | { type: 'A' | 'AAAA'; address: string }
  | { type: 'CNAME' | 'NS' | 'PTR'; name: string }
  | { type: 'MX'; priority: number; exchange: string }
  | { type: 'TXT'; strings: string[] }
  | {
      type: 'SOA';
      mname: string;
      rname: string;
      serial: number;
      refresh: number;
      retry: number;
      expire: number;
      minimum: number;
    }
  | { type: 'SRV'; priority: number; weight: number; port: number; target: string }
  | { type: 'CAA'; flags: number; tag: string; value: string };

export interface TestRecord {
  readonly name: string;
  readonly ttl?: number;
  readonly data: Data;
}

const TYPE_CODES: Record<DnsRecordType, number> = {
  A: 1,
  NS: 2,
  CNAME: 5,
  SOA: 6,
  PTR: 12,
  MX: 15,
  TXT: 16,
  AAAA: 28,
  SRV: 33,
  CAA: 257,
};

function encodeName(name: string): Buffer {
  const parts = name
    .replace(/\.$/, '')
    .split('.')
    .filter((label) => label !== '')
    .map((label) => Buffer.concat([Buffer.from([label.length]), Buffer.from(label, 'ascii')]));
  return Buffer.concat([...parts, Buffer.from([0])]);
}

const u16 = (value: number): Buffer => {
  const buffer = Buffer.alloc(2);
  buffer.writeUInt16BE(value);
  return buffer;
};
const u32 = (value: number): Buffer => {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value);
  return buffer;
};

function encodeData(data: Data): Buffer {
  switch (data.type) {
    case 'A':
      return Buffer.from(data.address.split('.').map(Number));
    case 'AAAA': {
      const value = parseIpv6(data.address) ?? 0n;
      return Buffer.from(value.toString(16).padStart(32, '0'), 'hex');
    }
    case 'CNAME':
    case 'NS':
    case 'PTR':
      return encodeName(data.name);
    case 'MX':
      return Buffer.concat([u16(data.priority), encodeName(data.exchange)]);
    case 'TXT':
      return Buffer.concat(
        data.strings.map((text) => Buffer.concat([Buffer.from([text.length]), Buffer.from(text)])),
      );
    case 'SOA':
      return Buffer.concat([
        encodeName(data.mname),
        encodeName(data.rname),
        u32(data.serial),
        u32(data.refresh),
        u32(data.retry),
        u32(data.expire),
        u32(data.minimum),
      ]);
    case 'SRV':
      return Buffer.concat([
        u16(data.priority),
        u16(data.weight),
        u16(data.port),
        encodeName(data.target),
      ]);
    case 'CAA':
      return Buffer.concat([
        Buffer.from([data.flags, data.tag.length]),
        Buffer.from(data.tag),
        Buffer.from(data.value),
      ]);
  }
}

/** The question's name (lower case) and type, and the byte after it, or null. */
function readQuestion(packet: Buffer): { name: string; type: number; end: number } | null {
  let offset = 12;
  const labels: string[] = [];
  while (offset < packet.length) {
    const length = packet[offset] as number;
    offset += 1;
    if (length === 0) break;
    if (length > 63) return null;
    labels.push(packet.subarray(offset, offset + length).toString('ascii'));
    offset += length;
  }
  if (offset + 4 > packet.length) return null;
  return {
    name: labels.join('.').toLowerCase(),
    type: packet.readUInt16BE(offset),
    end: offset + 4,
  };
}

function answer(query: Buffer, records: readonly TestRecord[]): Buffer | null {
  if (query.length < 12) return null;
  const question = readQuestion(query);
  if (!question) return null;
  const named = records.filter((record) => record.name.toLowerCase() === question.name);
  const matching = named.filter((record) => TYPE_CODES[record.data.type] === question.type);
  // NXDOMAIN when the name is unknown, an empty answer (NODATA) when only the type is.
  const rcode = named.length === 0 ? 3 : 0;
  const header = Buffer.concat([
    query.subarray(0, 2),
    u16(0x8400 | (query.readUInt16BE(2) & 0x0100) | rcode),
    u16(1),
    u16(matching.length),
    u16(0),
    u16(0),
  ]);
  const answers = matching.map((record) => {
    const data = encodeData(record.data);
    return Buffer.concat([
      u16(0xc00c),
      u16(TYPE_CODES[record.data.type]),
      u16(1),
      u32(record.ttl ?? 300),
      u16(data.length),
      data,
    ]);
  });
  return Buffer.concat([header, query.subarray(12, question.end), ...answers]);
}

export interface TestDnsServer {
  /** "127.0.0.1:port", as a server for dns.Resolver. */
  readonly server: string;
  readonly port: number;
  close(): Promise<void>;
}

export async function startTestDnsServer(records: readonly TestRecord[]): Promise<TestDnsServer> {
  const socket: Socket = createSocket('udp4');
  socket.on('message', (message, remote) => {
    const reply = answer(message, records);
    if (reply) socket.send(reply, remote.port, remote.address);
  });
  await new Promise<void>((resolve) => socket.bind(0, '127.0.0.1', resolve));
  const { port } = socket.address();
  return {
    server: `127.0.0.1:${port}`,
    port,
    close: () => new Promise((resolve) => socket.close(() => resolve())),
  };
}

/** One record of every type the DNS tool asks for, in the zone "example.test". */
export const SAMPLE_RECORDS: readonly TestRecord[] = [
  { name: 'example.test', data: { type: 'A', address: '192.0.2.1' } },
  { name: 'example.test', data: { type: 'AAAA', address: '2001:db8::1' } },
  { name: 'www.example.test', data: { type: 'CNAME', name: 'example.test' } },
  { name: 'example.test', data: { type: 'MX', priority: 10, exchange: 'mail.example.test' } },
  { name: 'example.test', data: { type: 'NS', name: 'ns1.example.test' } },
  { name: 'example.test', data: { type: 'TXT', strings: ['v=spf1 ', '-all'] } },
  {
    name: 'example.test',
    data: {
      type: 'SOA',
      mname: 'ns1.example.test',
      rname: 'admin.example.test',
      serial: 2026121501,
      refresh: 3600,
      retry: 600,
      expire: 86400,
      minimum: 300,
    },
  },
  {
    name: '_sip._tcp.example.test',
    data: { type: 'SRV', priority: 0, weight: 5, port: 5060, target: 'sip.example.test' },
  },
  { name: 'example.test', data: { type: 'CAA', flags: 0, tag: 'issue', value: 'ca.example.test' } },
  { name: '1.2.0.192.in-addr.arpa', data: { type: 'PTR', name: 'example.test' } },
];
