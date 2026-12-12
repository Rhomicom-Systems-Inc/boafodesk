import { describe, expect, it, vi } from 'vitest';
import { PORT_MAX_CHUNK } from '../shared/host-protocol';
import { FakePort } from './fake-api';
import { PortChannel } from './port-channel';

function setup(): { port: FakePort; channel: PortChannel } {
  const port = new FakePort();
  return { port, channel: new PortChannel(port.asPort()) };
}

describe('PortChannel', () => {
  it('starts connecting, listens to nothing and opens on request', () => {
    const { port, channel } = setup();
    const onopen = vi.fn();
    channel.onopen = onopen;
    expect(channel.readyState).toBe(0);
    expect(channel.binaryType).toBe('arraybuffer');
    expect(channel.protocol).toBe('');
    expect(port.onmessage).toBeNull();
    expect(onopen).not.toHaveBeenCalled();
    channel.open();
    expect(channel.readyState).toBe(1);
    expect(onopen).toHaveBeenCalledTimes(1);
    expect(port.onmessage).not.toBeNull();
    channel.open();
    expect(onopen).toHaveBeenCalledTimes(1);
  });

  it('hands incoming buffers to noVNC and acknowledges each one', () => {
    const { port, channel } = setup();
    const received: number[] = [];
    channel.onmessage = (event) => received.push(event.data.byteLength);
    channel.open();
    port.deliver(new ArrayBuffer(10));
    port.deliver(new ArrayBuffer(300));
    expect(received).toEqual([10, 300]);
    expect(port.posted.map((item) => item.message)).toEqual([{ ack: 10 }, { ack: 300 }]);
  });

  it('ignores messages that are not ArrayBuffers and empty buffers', () => {
    const { port, channel } = setup();
    const onmessage = vi.fn();
    channel.onmessage = onmessage;
    channel.open();
    port.deliver('text');
    port.deliver({ ack: 5 });
    port.deliver(new Uint8Array(4));
    port.deliver(new ArrayBuffer(0));
    expect(onmessage).toHaveBeenCalledTimes(1);
    expect(port.posted).toEqual([]);
  });

  it('splits outgoing data into chunks of at most 64 KiB and posts copies without a transfer list', () => {
    const { port, channel } = setup();
    channel.open();
    const source = new Uint8Array(PORT_MAX_CHUNK * 2 + 5).map((_, index) => index % 251);
    channel.send(source);
    expect(port.posted).toHaveLength(3);
    const sizes = port.posted.map((item) => (item.message as ArrayBuffer).byteLength);
    expect(sizes).toEqual([PORT_MAX_CHUNK, PORT_MAX_CHUNK, 5]);
    for (const item of port.posted) {
      expect(item.transfer).toBeUndefined();
    }
    // noVNC reuses its buffer, so changing it later must not change what was sent.
    source.fill(0);
    const first = new Uint8Array(port.posted[0]!.message as ArrayBuffer);
    expect(first[1]).toBe(1);
  });

  it('sends a view of a larger buffer from its offset', () => {
    const { port, channel } = setup();
    channel.open();
    const buffer = new Uint8Array([9, 9, 1, 2, 3, 9]).buffer;
    channel.send(new Uint8Array(buffer, 2, 3));
    expect([...new Uint8Array(port.posted[0]!.message as ArrayBuffer)]).toEqual([1, 2, 3]);
  });

  it('does not send before it is open or after it is closed', () => {
    const { port, channel } = setup();
    channel.send(new Uint8Array(3));
    channel.open();
    channel.close();
    channel.send(new Uint8Array(3));
    expect(port.posted).toEqual([]);
  });

  it('closes the port without an ack when noVNC throws on incoming data', async () => {
    const { port, channel } = setup();
    const failure = new Error('bad update');
    const onerror = vi.fn();
    const onclose = vi.fn();
    channel.onmessage = () => {
      throw failure;
    };
    channel.onerror = onerror;
    channel.onclose = onclose;
    channel.open();
    port.deliver(new ArrayBuffer(8));
    expect(onerror).toHaveBeenCalledWith(failure);
    expect(port.closed).toBe(true);
    expect(port.posted).toEqual([]);
    await Promise.resolve();
    expect(onclose).toHaveBeenCalledTimes(1);
  });

  it('closes the port, goes through closing to closed and calls onclose once', async () => {
    const { port, channel } = setup();
    const onclose = vi.fn();
    channel.onclose = onclose;
    channel.open();
    channel.close();
    expect(channel.readyState).toBe(2);
    expect(port.closed).toBe(true);
    expect(port.onmessage).toBeNull();
    expect(onclose).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(channel.readyState).toBe(3);
    expect(onclose).toHaveBeenCalledTimes(1);
    channel.close();
    await Promise.resolve();
    expect(onclose).toHaveBeenCalledTimes(1);
  });

  it('does not open after it was closed', () => {
    const { channel } = setup();
    const onopen = vi.fn();
    channel.onopen = onopen;
    channel.close();
    channel.open();
    expect(onopen).not.toHaveBeenCalled();
  });
});
