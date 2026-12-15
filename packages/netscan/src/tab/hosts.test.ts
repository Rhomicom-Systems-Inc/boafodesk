import { describe, expect, it } from 'vitest';
import { host } from './fake-api';
import {
  bestName,
  hostLinks,
  ipToNumber,
  matchesFilter,
  sshPort,
  viewHosts,
  vncPort,
  webUrls,
} from './hosts';

describe('hosts', () => {
  it('turns addresses into numbers that sort correctly', () => {
    expect(ipToNumber('10.0.0.9')).toBeLessThan(ipToNumber('10.0.0.10'));
    expect(ipToNumber('255.255.255.255')).toBe(4_294_967_295);
  });

  it('picks the best name in order: mDNS, NetBIOS, reverse DNS', () => {
    expect(bestName(host('1.1.1.1', { reverseDns: 'r', netbiosName: 'n', mdnsName: 'm' }))).toBe(
      'm',
    );
    expect(bestName(host('1.1.1.1', { reverseDns: 'r', netbiosName: 'n' }))).toBe('n');
    expect(bestName(host('1.1.1.1', { reverseDns: 'r' }))).toBe('r');
    expect(bestName(host('1.1.1.1'))).toBeNull();
  });

  it('matches every word of a filter', () => {
    const item = host('10.0.0.5', {
      vendor: 'Acme Corp',
      openPorts: [{ port: 22, service: 'ssh' }],
    });
    expect(matchesFilter(item, 'acme ssh')).toBe(true);
    expect(matchesFilter(item, 'acme rdp')).toBe(false);
    expect(matchesFilter(item, '')).toBe(true);
  });

  it('breaks ties by IP address', () => {
    const list = [host('10.0.0.3', { vendor: 'A' }), host('10.0.0.2', { vendor: 'A' })];
    expect(viewHosts(list, '', 'vendor', 'desc').map((item) => item.ip)).toEqual([
      '10.0.0.2',
      '10.0.0.3',
    ]);
  });

  it('builds web addresses from the IP and port, never a name', () => {
    const item = host('10.0.0.5', {
      mdnsName: 'evil.example',
      openPorts: [
        { port: 8080, service: null },
        { port: 443, service: null },
        { port: 80, service: null },
        { port: 8443, service: null },
      ],
    });
    expect(webUrls(item)).toEqual([
      'https://10.0.0.5/',
      'https://10.0.0.5:8443/',
      'http://10.0.0.5/',
      'http://10.0.0.5:8080/',
    ]);
    expect(webUrls(host('10.0.0.5'))).toEqual([]);
  });

  it('finds the SSH port', () => {
    expect(sshPort(host('1.1.1.1', { openPorts: [{ port: 2200, service: 'ssh' }] }))).toBe(2200);
    expect(sshPort(host('1.1.1.1'))).toBe(22);
  });
});

describe('vncPort', () => {
  it('finds an open port from 5900 to 5910 only', () => {
    expect(vncPort(host('1.1.1.1', { openPorts: [{ port: 5900, service: null }] }))).toBe(5900);
    expect(vncPort(host('1.1.1.1', { openPorts: [{ port: 5910, service: 'vnc' }] }))).toBe(5910);
    expect(vncPort(host('1.1.1.1', { openPorts: [{ port: 5899, service: null }] }))).toBeNull();
    expect(vncPort(host('1.1.1.1', { openPorts: [{ port: 5911, service: null }] }))).toBeNull();
    expect(vncPort(host('1.1.1.1'))).toBeNull();
  });
});

describe('hostLinks', () => {
  it('offers each kind for its open port, built from the IP', () => {
    const links = hostLinks(
      host('192.168.1.5', {
        mdnsName: 'box.local',
        openPorts: [
          { port: 21, service: 'ftp' },
          { port: 2222, service: 'ssh' },
          { port: 5901, service: null },
          { port: 8080, service: null },
          { port: 443, service: null },
        ],
      }),
    );
    expect(links).toEqual([
      { kind: 'ssh', text: 'ssh://192.168.1.5:2222' },
      { kind: 'sftp', text: 'sftp://192.168.1.5:2222' },
      { kind: 'ftp', text: 'ftp://192.168.1.5' },
      { kind: 'ftps', text: 'ftps://192.168.1.5' },
      { kind: 'vnc', text: 'vnc://192.168.1.5:5901' },
      { kind: 'https', text: 'https://192.168.1.5/' },
    ]);
  });

  it('offers SSH on port 22 only when it is open or the ports were not scanned', () => {
    expect(hostLinks(host('10.0.0.2')).map((link) => link.text)).toEqual([
      'ssh://10.0.0.2',
      'sftp://10.0.0.2',
    ]);
    expect(hostLinks(host('10.0.0.3', { openPorts: [{ port: 80, service: null }] }))).toEqual([
      { kind: 'http', text: 'http://10.0.0.3/' },
    ]);
  });
});
