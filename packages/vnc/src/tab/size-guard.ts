import { MAX_FRAMEBUFFER_SIDE } from '../shared/host-protocol';
import type { RfbConstructor } from './vnc-tab';

/** Thrown inside noVNC when the server asks for a desktop larger than the cap. */
export class FramebufferTooLargeError extends Error {
  constructor(width: number, height: number) {
    super(`The remote desktop is too large (${width} x ${height})`);
    this.name = 'FramebufferTooLargeError';
  }
}

type ResizeFn = (this: unknown, width: number, height: number) => void;
const guarded = new WeakSet<object>();

/**
 * Makes noVNC refuse a desktop with a side over MAX_FRAMEBUFFER_SIDE before
 * it sizes its canvas. The bridge checks ServerInit, but it does not read
 * the server's updates, so DesktopSize and ExtendedDesktopSize resizes are
 * checked here (decision record 0025, item 9).
 *
 * Every resize in noVNC 1.7.0 (ServerInit, DesktopSize, ExtendedDesktopSize)
 * goes through the private RFB method `_resize`, which this wraps. The wrap
 * throws, which stops noVNC mid-message; PortChannel then closes the port,
 * which ends the session. If `_resize` is missing (a noVNC upgrade), this
 * throws so the tab fails to load instead of running unguarded.
 */
export function guardFramebufferSize(Rfb: RfbConstructor): RfbConstructor {
  const proto = Rfb.prototype as { _resize?: ResizeFn };
  if (guarded.has(proto)) return Rfb;
  const resize = proto._resize;
  if (typeof resize !== 'function') {
    throw new Error('noVNC has no _resize method; the desktop size check cannot run');
  }
  proto._resize = function (this: unknown, width: number, height: number): void {
    if (width > MAX_FRAMEBUFFER_SIDE || height > MAX_FRAMEBUFFER_SIDE) {
      throw new FramebufferTooLargeError(width, height);
    }
    resize.call(this, width, height);
  };
  guarded.add(proto);
  return Rfb;
}
