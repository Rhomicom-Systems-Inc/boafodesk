import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DNS_RECORD_TYPES } from '@boafodesk/contracts';
import { arpaName, lookupDns, type DnsResolverLike } from './dns-tool';
import { SAMPLE_RECORDS, startTestDnsServer, type TestDnsServer } from './test-dns-server';

let dns: TestDnsServer;
beforeAll(async () => {
  dns = await startTestDnsServer(SAMPLE_RECORDS);
});
afterAll(async () => {
  await dns.close();
});

const open = (): AbortSignal => new AbortController().signal;

describe('arpaName', () => {
  it('builds reverse names for both families', () => {
    expect(arpaName('192.0.2.1')).toBe('1.2.0.192.in-addr.arpa');
    expect(arpaName('2001:db8::1')).toBe(
      '1.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.8.b.d.0.1.0.0.2.ip6.arpa',
    );
    expect(arpaName('example.test')).toBeNull();
  });
});

describe('lookupDns against a local server', () => {
  const expected: Record<string, [string, string]> = {
    A: ['example.test', '192.0.2.1  TTL 300'],
    AAAA: ['example.test', '2001:db8::1  TTL 300'],
    CNAME: ['www.example.test', 'example.test'],
    MX: ['example.test', '10 mail.example.test'],
    NS: ['example.test', 'ns1.example.test'],
    TXT: ['example.test', 'v=spf1 -all'],
    SOA: ['example.test', 'ns1.example.test admin.example.test 2026121501 3600 600 86400 300'],
    SRV: ['_sip._tcp.example.test', '0 5 5060 sip.example.test'],
    CAA: ['example.test', '0 issue "ca.example.test"'],
    PTR: ['192.0.2.1', 'example.test'],
  };

  it.each(DNS_RECORD_TYPES)('returns %s records from the chosen server', async (type) => {
    const [name, record] = expected[type] as [string, string];
    const result = await lookupDns(name, type, dns.server, open());
    expect(result.status).toBe('ok');
    expect(result.server).toBe(dns.server);
    expect(result.records).toEqual([record]);
  });

  it('asks for the arpa name when PTR is given an address', async () => {
    const result = await lookupDns('192.0.2.1', 'PTR', dns.server, open());
    expect(result.name).toBe('1.2.0.192.in-addr.arpa');
  });

  it('tells no data from an unknown name', async () => {
    expect((await lookupDns('example.test', 'PTR', dns.server, open())).status).toBe('nodata');
    expect((await lookupDns('missing.example.test', 'A', dns.server, open())).status).toBe(
      'notfound',
    );
  });

  it('uses the first system server when none is chosen', async () => {
    const result = await lookupDns('example.test', 'A', null, open(), {
      systemServers: () => [dns.server, '192.0.2.53'],
    });
    expect(result.server).toBe(dns.server);
    expect(result.status).toBe('ok');
  });

  it('fails plainly with no system server', async () => {
    await expect(
      lookupDns('example.test', 'A', null, open(), { systemServers: () => [] }),
    ).rejects.toThrow('No DNS server');
  });
});

describe('lookupDns errors', () => {
  const failing = (code: string, cancelled?: { cancel: boolean }): DnsResolverLike => {
    const fail = (): Promise<never> => Promise.reject(Object.assign(new Error(code), { code }));
    return {
      setServers: () => undefined,
      getServers: () => [],
      cancel: () => {
        if (cancelled) cancelled.cancel = true;
      },
      resolve4: fail,
      resolve6: fail,
      resolveCname: fail,
      resolveMx: fail,
      resolveNs: fail,
      resolveTxt: fail,
      resolveSoa: fail,
      resolveSrv: fail,
      resolveCaa: fail,
      resolvePtr: fail,
    };
  };

  it.each([
    ['ETIMEOUT', 'timeout'],
    ['EREFUSED', 'refused'],
    ['ESERVFAIL', 'servfail'],
    ['EBADRESP', 'error'],
  ])('maps %s to %s', async (code, status) => {
    const result = await lookupDns('example.test', 'A', '192.0.2.53', open(), {
      createResolver: () => failing(code),
    });
    expect(result.status).toBe(status);
    expect(result.records).toEqual([]);
  });

  it('cancels the query when the run is cancelled', async () => {
    const controller = new AbortController();
    const seen = { cancel: false };
    const resolver = failing('ECANCELLED', seen);
    resolver.resolve4 = () =>
      new Promise((_resolve, reject) => {
        controller.signal.addEventListener('abort', () =>
          reject(Object.assign(new Error('cancelled'), { code: 'ECANCELLED' })),
        );
      });
    const pending = lookupDns('example.test', 'A', '192.0.2.53', controller.signal, {
      createResolver: () => resolver,
    });
    controller.abort();
    await expect(pending).rejects.toBeDefined();
    expect(seen.cancel).toBe(true);
  });
});
