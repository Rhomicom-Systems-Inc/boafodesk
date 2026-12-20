import type { SerializedTab, TabInstance, TabKind } from '@boafodesk/contracts';

/** What the workbench knows about one open tab. */
export interface TabRecord {
  readonly id: string;
  readonly kindId: string;
  /** The title the kind set, or the one the tab opened with. */
  title: string;
  /** A name the user gave the tab, shown instead of `title`. null when not renamed. */
  customTitle: string | null;
  /** The next file opened from the file tree takes this tab's place. */
  preview: boolean;
  /** State the tab was opened with; used until the tab has rendered. */
  readonly initialState: unknown;
  instance: TabInstance<unknown> | null;
}

/** Turns an open tab into the form sent to main and to other windows. */
export function serializeTab(record: TabRecord): SerializedTab {
  return {
    id: record.id,
    kind: record.kindId,
    title: record.title,
    ...(record.customTitle !== null ? { customTitle: record.customTitle } : {}),
    ...(record.preview ? { preview: true } : {}),
    state: record.instance ? record.instance.serialize() : record.initialState,
  };
}

/** The title a tab shows: the user's name for it, or the kind's title. */
export function displayTitle(record: Pick<TabRecord, 'title' | 'customTitle'>): string {
  return record.customTitle ?? record.title;
}

/** Longest tab name, the limit of the session file. */
export const MAX_TAB_NAME_LENGTH = 512;

/**
 * Cleans a name the user typed for a tab: control characters become spaces,
 * runs of spaces become one, and the ends are trimmed. Returns null for a
 * name that is empty after that.
 */
export function normalizeTabName(name: string): string | null {
  const cleaned = name
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned ? cleaned.slice(0, MAX_TAB_NAME_LENGTH).trimEnd() : null;
}

export type RestoreResult =
  { ok: true; kind: TabKind<unknown>; state: unknown } | { ok: false; error: string };

/** Checks a tab received from another window against the kinds this window knows. */
export function restoreTab(
  tab: SerializedTab,
  kinds: ReadonlyMap<string, TabKind<unknown>>,
): RestoreResult {
  const kind = kinds.get(tab.kind);
  if (!kind) return { ok: false, error: `Unknown tab kind: ${tab.kind}` };
  try {
    return { ok: true, kind, state: kind.restore(tab.state) };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
