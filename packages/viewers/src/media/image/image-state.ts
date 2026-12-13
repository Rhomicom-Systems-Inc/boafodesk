import { z } from 'zod';
import { viewerInitSchema } from '@boafodesk/contracts';
import { MAX_SCALE, MIN_SCALE } from './zoom';

/**
 * A tab of the image viewer: the file, how it is zoomed, and where the user
 * had scrolled to. There is nothing to save, so no dirty state.
 */
export const imageStateSchema = viewerInitSchema.extend({
  /** `fit` shrinks the image to the window. `custom` uses `scale`. */
  mode: z.enum(['fit', 'custom']).default('fit'),
  scale: z.number().min(MIN_SCALE).max(MAX_SCALE).default(1),
  scrollLeft: z.number().nonnegative().optional(),
  scrollTop: z.number().nonnegative().optional(),
});
export type ImageState = z.infer<typeof imageStateSchema>;

export function createImageState(init: Partial<ImageState> = {}): ImageState {
  return imageStateSchema.parse(init);
}

export function restoreImageState(saved: unknown): ImageState {
  return imageStateSchema.parse(saved);
}
