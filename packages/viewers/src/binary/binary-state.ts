import { z } from 'zod';
import { binaryTextEncodingSchema, viewerInitSchema } from '@boafodesk/contracts';

/**
 * A tab of the binary view: the file, the byte offset at the top of the view,
 * the mode and the text encoding. The view never edits, so there is no dirty
 * state. `mode` is absent until the file is first read: then Hex for a file
 * that looks binary, Text for any other.
 */
export const binaryStateSchema = viewerInitSchema.extend({
  offset: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).default(0),
  mode: z.enum(['hex', 'text']).optional(),
  encoding: binaryTextEncodingSchema.default('utf-8'),
});
export type BinaryState = z.infer<typeof binaryStateSchema>;
export type BinaryMode = NonNullable<BinaryState['mode']>;

export function createBinaryState(init: Partial<BinaryState> = {}): BinaryState {
  return binaryStateSchema.parse(init);
}

export function restoreBinaryState(saved: unknown): BinaryState {
  return binaryStateSchema.parse(saved);
}
