import type { CloseRisk } from '@boafodesk/contracts';

/** Which tabs a close from the tab menu covers, besides the tab itself. */
export type CloseRange = 'one' | 'others' | 'left' | 'right' | 'all';

/**
 * The tabs a close covers. `groupTabIds` is the tab's group in strip order,
 * so left and right count within that group only.
 */
export function selectCloseRange(
  groupTabIds: readonly string[],
  tabId: string,
  range: CloseRange,
): string[] {
  const index = groupTabIds.indexOf(tabId);
  if (index < 0) return [];
  switch (range) {
    case 'one':
      return [tabId];
    case 'others':
      return groupTabIds.filter((id) => id !== tabId);
    case 'left':
      return groupTabIds.slice(0, index);
    case 'right':
      return groupTabIds.slice(index + 1);
    case 'all':
      return [...groupTabIds];
  }
}

/** What closing one tab would lose. */
export interface TabLoss {
  readonly title: string;
  readonly dirty: boolean;
  readonly risks: readonly CloseRisk[];
}

export interface CloseConfirmation {
  readonly message: string;
  readonly detail: string;
  readonly buttons: string[];
  /** Index of the button that saves the unsaved tabs first, or -1. */
  readonly saveId: number;
  readonly cancelId: number;
}

/** Most lines the list in the dialog shows before it says how many more there are. */
export const MAX_LISTED = 12;

/**
 * The one dialog a close shows, or null when nothing would be lost. It lists
 * every unsaved tab and every risk. With unsaved tabs the buttons are Save all
 * and close, Close without saving and Cancel; otherwise Close and Cancel.
 */
export function buildCloseConfirmation(
  losses: readonly TabLoss[],
  t: (key: string, values?: Record<string, string | number>) => string,
): CloseConfirmation | null {
  const lines: string[] = [];
  let dirtyCount = 0;
  for (const loss of losses) {
    if (loss.dirty) {
      dirtyCount += 1;
      lines.push(t('closeLossUnsaved', { title: loss.title }));
    }
    for (const risk of loss.risks) {
      lines.push(t('closeLossRisk', { title: loss.title, label: risk.label }));
    }
  }
  if (lines.length === 0) return null;
  const shown = lines.slice(0, MAX_LISTED);
  if (lines.length > shown.length) {
    shown.push(t('closeLossMore', { count: lines.length - shown.length }));
  }
  const buttons =
    dirtyCount > 0
      ? [t('saveAllAndClose'), t('closeWithoutSaving'), t('cancel')]
      : [t('close'), t('cancel')];
  return {
    message: t('closeTabsMessage', { count: losses.length }),
    detail: shown.join('\n'),
    buttons,
    saveId: dirtyCount > 0 ? 0 : -1,
    cancelId: buttons.length - 1,
  };
}
