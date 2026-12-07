import { describe, expect, it } from 'vitest';
import { clampBounds } from './bounds';

const primary = { x: 0, y: 25, width: 1440, height: 875 };
const right = { x: 1440, y: 0, width: 1920, height: 1080 };

describe('clampBounds', () => {
  it('keeps bounds that show on a display', () => {
    const saved = { x: 100, y: 100, width: 800, height: 600 };
    expect(clampBounds(saved, [primary, right], primary)).toEqual(saved);
    const onSecond = { x: 2000, y: 200, width: 1000, height: 700 };
    expect(clampBounds(onSecond, [primary, right], primary)).toEqual(onSecond);
  });

  it('keeps a window that is partly off screen but can still be grabbed', () => {
    const saved = { x: -700, y: 100, width: 800, height: 600 };
    expect(clampBounds(saved, [primary], primary)).toEqual(saved);
  });

  it('centers on the primary display when the saved display is gone', () => {
    const saved = { x: 2000, y: 200, width: 1000, height: 700 };
    expect(clampBounds(saved, [primary], primary)).toEqual({
      x: 220,
      y: 112,
      width: 1000,
      height: 700,
    });
  });

  it('shrinks a window larger than the primary display', () => {
    const saved = { x: 5000, y: 5000, width: 3000, height: 2000 };
    expect(clampBounds(saved, [primary], primary)).toEqual(primary);
  });

  it('moves a window that shows only a sliver', () => {
    const saved = { x: 1400, y: 100, width: 800, height: 600 };
    expect(clampBounds(saved, [primary], primary).x).toBe(320);
  });
});
