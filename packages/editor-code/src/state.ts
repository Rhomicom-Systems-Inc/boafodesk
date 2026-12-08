import { z } from 'zod';
import { documentStateSchema, newDocumentState } from '@boafodesk/contracts';
import type { TextLocation } from '@boafodesk/contracts';

const offset = z.number().int().nonnegative();

/** A tab of the code editor: the document, plus where the user was in it. */
export const codeStateSchema = documentStateSchema.extend({
  /** Cursor as character offsets. Clamped to the text when it loads. */
  selection: z.object({ anchor: offset, head: offset }).optional(),
  scrollTop: z.number().nonnegative().optional(),
  /** Place to reveal once the text has loaded. Dropped from the state after that. */
  location: z
    .object({ line: z.number().int().positive(), column: z.number().int().positive().optional() })
    .optional(),
});
export type CodeState = z.infer<typeof codeStateSchema>;

export interface CodeInit {
  path?: string | null;
  location?: TextLocation;
}

/** `init` may also carry a full state (e.g. a tab moved from another window). */
export function createCodeState(init: Partial<CodeState> = {}): CodeState {
  const base = newDocumentState(init.bufferId ?? crypto.randomUUID(), init.path ?? null);
  return codeStateSchema.parse({
    ...base,
    ...(init.encoding !== undefined ? { encoding: init.encoding } : {}),
    ...(init.bom !== undefined ? { bom: init.bom } : {}),
    ...(init.eol !== undefined ? { eol: init.eol } : {}),
    ...(init.diskMtimeMs !== undefined ? { diskMtimeMs: init.diskMtimeMs } : {}),
    ...(init.selection !== undefined ? { selection: init.selection } : {}),
    ...(init.scrollTop !== undefined ? { scrollTop: init.scrollTop } : {}),
    ...(init.location !== undefined ? { location: init.location } : {}),
  });
}

export function restoreCodeState(saved: unknown): CodeState {
  return codeStateSchema.parse(saved);
}

export function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}
