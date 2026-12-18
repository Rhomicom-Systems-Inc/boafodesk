import type { RfbConstructor } from './vnc-tab';

interface RfbCursorImage {
  rgbaPixels: Uint8Array;
  w: number;
  h: number;
  hotx: number;
  hoty: number;
}

const upgraded = new WeakSet<object>();

function buildDotCursor(): RfbCursorImage {
  const size = 11;
  const center = 5;
  const rgbaPixels = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const dx = x - center;
      const dy = y - center;
      const d2 = dx * dx + dy * dy;
      const offset = (y * size + x) * 4;
      if (d2 <= 9) {
        rgbaPixels[offset] = 255;
        rgbaPixels[offset + 1] = 255;
        rgbaPixels[offset + 2] = 255;
        rgbaPixels[offset + 3] = 255;
      } else if (d2 <= 25) {
        rgbaPixels[offset] = 0;
        rgbaPixels[offset + 1] = 0;
        rgbaPixels[offset + 2] = 0;
        rgbaPixels[offset + 3] = 255;
      }
    }
  }
  return { rgbaPixels, w: size, h: size, hotx: center, hoty: center };
}

/**
 * Replaces noVNC's 3x3 static dot cursor with an 11x11 black-bordered white dot
 * so a remote desktop without a server cursor bitmap stays easy to spot on HiDPI
 * displays in control mode. Leaves fake RFB constructors without `cursors` untouched.
 */
export function upgradeDotCursor(Rfb: RfbConstructor): RfbConstructor {
  const withCursors = Rfb as unknown as { cursors?: { dot?: RfbCursorImage } };
  if (!withCursors.cursors?.dot || upgraded.has(Rfb)) return Rfb;
  if (withCursors.cursors.dot.w !== 11) {
    withCursors.cursors.dot = buildDotCursor();
  }
  upgraded.add(Rfb);
  return Rfb;
}
