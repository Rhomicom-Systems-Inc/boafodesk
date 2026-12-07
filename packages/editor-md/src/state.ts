import { documentStateSchema, newDocumentState, type TextLocation } from '@kentedesk/contracts';
import { z } from 'zod';

export const editorModeSchema = z.enum(['live', 'source']);
export type EditorMode = z.infer<typeof editorModeSchema>;

/** 1-based line and column of the cursor, the same in both modes. */
const cursorSchema = z.object({
  line: z.number().int().positive(),
  column: z.number().int().positive(),
});

export const markdownTabStateSchema = documentStateSchema.extend({
  mode: editorModeSchema,
  focusMode: z.boolean(),
  typewriterMode: z.boolean(),
  selection: cursorSchema.optional(),
  scrollTop: z.number().nonnegative().optional(),
});

export type MarkdownTabState = z.infer<typeof markdownTabStateSchema>;

/** What a new Markdown tab can start from: a file and a place to show. */
export interface MarkdownTabInit extends Partial<MarkdownTabState> {
  location?: TextLocation;
}

export function createMarkdownState(init: MarkdownTabInit = {}): MarkdownTabState {
  const { location, ...rest } = init;
  const base: MarkdownTabState = {
    ...newDocumentState(rest.bufferId ?? crypto.randomUUID(), rest.path ?? null),
    mode: 'live',
    focusMode: false,
    typewriterMode: false,
  };
  const state = { ...base, ...rest, bufferId: base.bufferId, path: base.path };
  if (location) state.selection = { line: location.line, column: location.column ?? 1 };
  return markdownTabStateSchema.parse(state);
}

/** The M0 tab state: only a buffer id, an optional path and a scroll offset. */
const m0StateSchema = z.object({
  bufferId: z.string().min(1).max(128),
  path: z.string().max(4096).optional(),
  scrollTop: z.number().optional(),
});

/**
 * Reads saved state. State from M0 has no document fields; it becomes a
 * clean document for its path in live mode.
 */
export function restoreMarkdownState(saved: unknown): MarkdownTabState {
  const current = markdownTabStateSchema.safeParse(saved);
  if (current.success) return current.data;
  const old = m0StateSchema.safeParse(saved);
  if (!old.success) throw current.error;
  return createMarkdownState({
    bufferId: old.data.bufferId,
    path: old.data.path ?? null,
    ...(old.data.scrollTop !== undefined && old.data.scrollTop >= 0
      ? { scrollTop: old.data.scrollTop }
      : {}),
  });
}
