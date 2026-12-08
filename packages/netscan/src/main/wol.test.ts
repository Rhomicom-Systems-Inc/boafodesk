import { describe, expect, it, vi } from 'vitest';
import { parseIpv4 } from '../shared/ipv4';
import { magicPacket, wake, WOL_PORT } from './wol';

const ip = (text: string): number => parseIpv4(text) as number;

describe('wake-on-LAN', () => {
  it('builds the magic packet', () => {
    const packet = magicPacket('aa:bb:cc:dd:ee:0f');
    expect(packet.length).toBe(102);
    expect([...packet.subarray(0, 6)]).toEqual([255, 255, 255, 255, 255, 255]);
    expect([...packet.subarray(96)]).toEqual([0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0x0f]);
    expect(() => magicPacket('aa:bb')).toThrow();
    expect(() => magicPacket('aa:bb:cc:dd:ee:zz')).toThrow();
  });

  it('sends only to local broadcast addresses', async () => {
    const send = vi.fn(async () => undefined);
    const local = [ip('192.168.1.255'), ip('10.0.0.255')];
    await wake('aa:bb:cc:dd:ee:ff', ip('10.0.0.255'), local, send);
    expect(send).toHaveBeenCalledWith(expect.any(Uint8Array), ip('10.0.0.255'), WOL_PORT);
    await wake('aa:bb:cc:dd:ee:ff', null, local, send);
    expect(send).toHaveBeenCalledTimes(3);
    await expect(wake('aa:bb:cc:dd:ee:ff', ip('8.8.8.8'), local, send)).rejects.toThrow(
      'not the broadcast',
    );
    await expect(wake('aa:bb:cc:dd:ee:ff', ip('192.168.1.7'), local, send)).rejects.toThrow();
    await expect(wake('aa:bb:cc:dd:ee:ff', null, [], send)).rejects.toThrow('No local network');
    expect(send).toHaveBeenCalledTimes(3);
  });
});
