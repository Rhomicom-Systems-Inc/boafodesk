import type { Bounds } from './session-schema';

/** How much of a window must lie on a display for the user to grab and move it. */
const MIN_VISIBLE_WIDTH = 100;
const MIN_VISIBLE_HEIGHT = 50;

function overlap(a: Bounds, b: Bounds): { width: number; height: number } {
  return {
    width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)),
    height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)),
  };
}

/**
 * Where to put a restored window. Saved bounds are kept when enough of the
 * window shows on one of `workAreas` (displays can be unplugged or moved
 * between runs). Otherwise the window is centered on the primary display,
 * shrunk to fit it.
 */
export function clampBounds(saved: Bounds, workAreas: readonly Bounds[], primary: Bounds): Bounds {
  const visible = workAreas.some((area) => {
    const shown = overlap(saved, area);
    return (
      shown.width >= Math.min(MIN_VISIBLE_WIDTH, saved.width) &&
      shown.height >= Math.min(MIN_VISIBLE_HEIGHT, saved.height)
    );
  });
  if (visible) return saved;
  const width = Math.min(saved.width, primary.width);
  const height = Math.min(saved.height, primary.height);
  return {
    x: primary.x + Math.floor((primary.width - width) / 2),
    y: primary.y + Math.floor((primary.height - height) / 2),
    width,
    height,
  };
}
