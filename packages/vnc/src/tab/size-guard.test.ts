// @vitest-environment jsdom
import RFB, { type RfbChannel } from '@novnc/novnc';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import '../novnc-types';
import { MAX_FRAMEBUFFER_SIDE } from '../shared/host-protocol';
import type { RfbConstructor } from './vnc-tab';
import { FramebufferTooLargeError, guardFramebufferSize } from './size-guard';

/** A 2D context that accepts every call; jsdom has no canvas. */
function fakeContext(): unknown {
  return new Proxy(
    {},
    {
      get: (_target, key) =>
        key === 'getImageData' || key === 'createImageData'
          ? () => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 })
          : () => undefined,
      set: () => true,
    },
  );
}

/** Plays the server side of an RFB 3.8 session with no sign-in. */
class FakeServer implements RfbChannel {
  binaryType = 'arraybuffer';
  protocol = '';
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: ArrayBuffer }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  readonly errors: unknown[] = [];
  private stage = 0;

  open(): void {
    this.readyState = 1;
    this.onopen?.({});
    this.push(new TextEncoder().encode('RFB 003.008\n'));
  }

  send(): void {
    // Client version, then security type choice, then ClientInit.
    // Answers later, as a real channel would, not inside noVNC's own call.
    this.stage += 1;
    const reply = [Uint8Array.of(1, 1), Uint8Array.of(0, 0, 0, 0), serverInit(800, 600)][
      this.stage - 1
    ];
    if (reply) setTimeout(() => this.push(reply), 0);
  }

  close(): void {
    this.readyState = 3;
  }

  /** Sends bytes as PortChannel does: a throw closes the channel. */
  push(bytes: Uint8Array): void {
    try {
      this.onmessage?.({ data: bytes.slice().buffer });
    } catch (error) {
      this.errors.push(error);
      this.close();
    }
  }
}

function serverInit(width: number, height: number): Uint8Array {
  const name = new TextEncoder().encode('stub');
  const out = new Uint8Array(24 + name.length);
  const view = new DataView(out.buffer);
  view.setUint16(0, width);
  view.setUint16(2, height);
  // 32 bpp, depth 24, little endian, true colour, 255/255/255, shifts 16/8/0.
  out.set([32, 24, 0, 1, 0, 255, 0, 255, 0, 255, 16, 8, 0], 4);
  view.setUint32(20, name.length);
  out.set(name, 24);
  return out;
}

function update(encoding: number, width: number, height: number, body: number[] = []): Uint8Array {
  const out = new Uint8Array(16 + body.length);
  const view = new DataView(out.buffer);
  view.setUint16(2, 1);
  view.setUint16(8, width);
  view.setUint16(10, height);
  view.setInt32(12, encoding);
  out.set(body, 16);
  return out;
}

/** ExtendedDesktopSize body: one screen covering the desktop. */
function screens(width: number, height: number): number[] {
  return [
    1,
    0,
    0,
    0,
    0,
    0,
    0,
    1,
    0,
    0,
    0,
    0,
    width >> 8,
    width & 255,
    height >> 8,
    height & 255,
    0,
    0,
    0,
    0,
  ];
}

const resizeSpy = vi.fn();
let Guarded: RfbConstructor;

beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
    () => fakeContext() as RenderingContext,
  );
  const proto = RFB.prototype as unknown as { _resize: (w: number, h: number) => void };
  const original = proto._resize;
  proto._resize = function (this: unknown, width: number, height: number): void {
    resizeSpy(width, height);
    original.call(this, width, height);
  };
  Guarded = guardFramebufferSize(RFB as unknown as RfbConstructor);
});

afterEach(() => {
  resizeSpy.mockClear();
  document.body.replaceChildren();
});

async function connect(): Promise<FakeServer> {
  const server = new FakeServer();
  const target = document.createElement('div');
  document.body.append(target);
  new Guarded(target, server, { shared: true });
  await Promise.resolve();
  server.open();
  await vi.waitFor(() => expect(resizeSpy).toHaveBeenCalledWith(800, 600));
  return server;
}

describe('guardFramebufferSize with noVNC 1.7.0', () => {
  it('lets a desktop within the cap through ServerInit', async () => {
    const server = await connect();
    expect(server.errors).toEqual([]);
    expect(resizeSpy).toHaveBeenCalledWith(800, 600);
  });

  it.each([
    ['DesktopSize', -223, []],
    ['ExtendedDesktopSize', -308, screens(MAX_FRAMEBUFFER_SIDE + 1, 100)],
  ])('stops a %s resize over the cap before the canvas is sized', async (_name, encoding, body) => {
    const server = await connect();
    resizeSpy.mockClear();
    server.push(update(encoding, MAX_FRAMEBUFFER_SIDE + 1, 100, body));
    expect(server.errors).toHaveLength(1);
    expect(server.errors[0]).toBeInstanceOf(FramebufferTooLargeError);
    expect(server.readyState).toBe(3);
    expect(resizeSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['DesktopSize', -223, []],
    ['ExtendedDesktopSize', -308, screens(MAX_FRAMEBUFFER_SIDE, 100)],
  ])('allows a %s resize at the cap', async (_name, encoding, body) => {
    const server = await connect();
    resizeSpy.mockClear();
    server.push(update(encoding, MAX_FRAMEBUFFER_SIDE, 100, body));
    expect(server.errors).toEqual([]);
    expect(resizeSpy).toHaveBeenCalledWith(MAX_FRAMEBUFFER_SIDE, 100);
  });

  it('refuses a noVNC without the _resize hook', () => {
    class Bare {}
    expect(() => guardFramebufferSize(Bare as unknown as RfbConstructor)).toThrow(/_resize/);
  });
});
