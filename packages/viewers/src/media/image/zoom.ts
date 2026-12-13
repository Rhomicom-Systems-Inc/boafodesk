/** Zoom limits and steps for the image viewer. 1 is one image pixel per CSS pixel. */
export const MIN_SCALE = 0.02;
export const MAX_SCALE = 32;

const STEPS = [
  0.02, 0.05, 0.1, 0.17, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32,
] as const;

export function clampScale(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

/** The next step above (direction 1) or below (-1) `current`. Stays put at either end. */
export function stepScale(current: number, direction: 1 | -1): number {
  const epsilon = 1e-6;
  if (direction === 1) {
    return STEPS.find((step) => step > current + epsilon) ?? MAX_SCALE;
  }
  for (let i = STEPS.length - 1; i >= 0; i -= 1) {
    const step = STEPS[i];
    if (step !== undefined && step < current - epsilon) return step;
  }
  return MIN_SCALE;
}

/**
 * The scale that fits the whole image in the view. It never enlarges an
 * image past its real size, so a small icon stays sharp.
 */
export function fitScale(
  view: { width: number; height: number },
  image: { width: number; height: number },
): number {
  if (image.width <= 0 || image.height <= 0 || view.width <= 0 || view.height <= 0) return 1;
  return clampScale(Math.min(1, view.width / image.width, view.height / image.height));
}
