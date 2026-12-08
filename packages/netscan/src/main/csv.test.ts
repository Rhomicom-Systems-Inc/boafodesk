import { describe, expect, it } from 'vitest';
import { defaultCsvName, hostsToCsv, textCell } from './csv';
import { host } from './test-support';

describe('csv', () => {
  it('guards formula starts and quotes per RFC 4180', () => {
    expect(textCell(null)).toBe('');
    expect(textCell('plain')).toBe('plain');
    for (const start of ['=', '+', '-', '@', '\t', '\r']) {
      expect(textCell(`${start}1`).replace(/^"/, '').startsWith("'")).toBe(true);
    }
    expect(textCell('a,b')).toBe('"a,b"');
    expect(textCell('say "hi"')).toBe('"say ""hi"""');
    expect(textCell('line\nbreak')).toBe('"line\nbreak"');
    expect(textCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"');
  });

  it('writes alive hosts with a header and CRLF', () => {
    const csv = hostsToCsv([
      host('10.0.0.1', {
        rttMs: 1.25,
        mac: 'aa:bb:cc:dd:ee:ff',
        vendor: 'Maker, Inc.',
        netbiosName: '@evil',
        openPorts: [
          { port: 22, service: 'ssh' },
          { port: 8081, service: null },
        ],
      }),
      host('10.0.0.2', { alive: false }),
    ]);
    expect(csv).toBe(
      'ip,rtt_ms,mac,vendor,reverse_dns,mdns_name,netbios_name,open_ports\r\n' +
        '10.0.0.1,1.25,aa:bb:cc:dd:ee:ff,"Maker, Inc.",,,\'@evil,22/ssh 8081\r\n',
    );
  });

  it('names the file by local date', () => {
    expect(defaultCsvName(new Date(2026, 0, 5, 12))).toBe('boafodesk-scan-2026-01-05.csv');
  });
});
