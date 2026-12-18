import { describe, expect, it } from 'vitest';
import { upgradeDotCursor } from './cursor';
import type { RfbConstructor } from './vnc-tab';

function pixel(
  rgba: Uint8Array,
  width: number,
  x: number,
  y: number,
): [number, number, number, number] {
  const offset = (y * width + x) * 4;
  return [rgba[offset]!, rgba[offset + 1]!, rgba[offset + 2]!, rgba[offset + 3]!];
}

describe('upgradeDotCursor', () => {
  it('replaces a 3x3 RFB.cursors.dot with an 11x11 black-bordered white dot', () => {
    class StubRfb {
      static cursors = {
        dot: {
          rgbaPixels: new Uint8Array(3 * 3 * 4),
          w: 3,
          h: 3,
          hotx: 1,
          hoty: 1,
        },
      };
    }

    const result = upgradeDotCursor(StubRfb as unknown as RfbConstructor);
    expect(result).toBe(StubRfb);
    const { dot } = StubRfb.cursors;
    expect({ w: dot.w, h: dot.h, hotx: dot.hotx, hoty: dot.hoty }).toEqual({
      w: 11,
      h: 11,
      hotx: 5,
      hoty: 5,
    });
    expect(dot.rgbaPixels).toHaveLength(11 * 11 * 4);
    expect(pixel(dot.rgbaPixels, 11, 5, 5)).toEqual([255, 255, 255, 255]);
    expect(pixel(dot.rgbaPixels, 11, 0, 5)).toEqual([0, 0, 0, 255]);
    expect(pixel(dot.rgbaPixels, 11, 0, 0)).toEqual([0, 0, 0, 0]);

    // Calling again on the same constructor keeps the upgraded cursor.
    const same = dot;
    upgradeDotCursor(StubRfb as unknown as RfbConstructor);
    expect(StubRfb.cursors.dot).toBe(same);
  });

  it('ignores constructors that do not expose cursors.dot', () => {
    class Fake {}
    expect(() => upgradeDotCursor(Fake as unknown as RfbConstructor)).not.toThrow();
    expect(upgradeDotCursor(Fake as unknown as RfbConstructor)).toBe(Fake);
  });
});
