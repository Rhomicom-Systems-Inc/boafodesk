import { viewerInitSchema } from '@boafodesk/contracts';
import { z } from 'zod';

/** Saved state of an HTML preview tab: the file and whether remote content may load. */
export const htmlPreviewStateSchema = z.object({
  path: z.string().min(1).max(4096),
  allowRemote: z.boolean(),
});
export type HtmlPreviewState = z.infer<typeof htmlPreviewStateSchema>;

export function createHtmlPreviewState(init?: Partial<HtmlPreviewState>): HtmlPreviewState {
  const { path } = viewerInitSchema.parse(init);
  return { path, allowRemote: init?.allowRemote ?? false };
}

export function restoreHtmlPreviewState(saved: unknown): HtmlPreviewState {
  const withDefault =
    typeof saved === 'object' && saved !== null ? { allowRemote: false, ...saved } : saved;
  return htmlPreviewStateSchema.parse(withDefault);
}

/** True when the list names this exact file. The user allows remote content one file at a time. */
export function remoteContentAllowed(allowed: readonly string[], path: string): boolean {
  return allowed.includes(path);
}
