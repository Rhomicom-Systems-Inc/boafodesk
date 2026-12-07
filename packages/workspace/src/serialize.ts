import type { SerializedTab, TabInstance, TabKind } from '@kentedesk/contracts';

/** What the workbench knows about one open tab. */
export interface TabRecord {
  readonly id: string;
  readonly kindId: string;
  title: string;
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
    state: record.instance ? record.instance.serialize() : record.initialState,
  };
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

/** A tab that owns a live session can end it when the user closes the tab. */
export interface ClosableInstance {
  close(): void;
}

export function isClosable(
  instance: TabInstance<unknown>,
): instance is TabInstance<unknown> & ClosableInstance {
  return typeof (instance as Partial<ClosableInstance>).close === 'function';
}
