import type { Command, CommandContext, QuickPickItem, TextLocation } from '@boafodesk/contracts';
import { CODE_KIND_ID } from './kind';
import { openPreview, previewKindFor } from './preview';
import { DEFAULT_SETTINGS, WORD_WRAP_KEY } from './settings';

const isCodeTabActive = (context: CommandContext): boolean =>
  context.activeTab()?.kindId === CODE_KIND_ID;

/** "42" or "42:7" (line and column), both 1-based. */
export function parseLocation(query: string): TextLocation | null {
  const match = /^\s*(\d+)(?:\s*:\s*(\d+))?\s*$/.exec(query);
  if (!match) return null;
  const line = Number(match[1]);
  if (line < 1) return null;
  const column = match[2] === undefined ? 0 : Number(match[2]);
  return column >= 1 ? { line, column } : { line };
}

export const goToLineCommand: Command = {
  id: 'code.goToLine',
  titleKey: 'editor-code:goToLine',
  keybinding: 'Ctrl+G',
  enabled: isCodeTabActive,
  async run(context) {
    const tab = context.activeTab();
    if (tab?.kindId !== CODE_KIND_ID || !tab.instance?.reveal) return;
    const picked = await context.showQuickPick<TextLocation>({
      placeholder: context.translate('editor-code:goToLinePlaceholder'),
      items: (query): readonly QuickPickItem<TextLocation>[] => {
        const location = parseLocation(query);
        if (!location) return [];
        return [
          {
            label: context.translate(
              location.column ? 'editor-code:goToLineColumnItem' : 'editor-code:goToLineItem',
              { line: location.line, column: location.column ?? 1 },
            ),
            value: location,
          },
        ];
      },
    });
    if (picked) tab.instance.reveal(picked);
  },
};

export const toggleWordWrapCommand: Command = {
  id: 'code.toggleWordWrap',
  titleKey: 'editor-code:toggleWordWrap',
  enabled: isCodeTabActive,
  async run(context) {
    let current: boolean = DEFAULT_SETTINGS.wordWrap;
    try {
      current = context.settings.get<boolean>(WORD_WRAP_KEY);
    } catch {
      // The setting is not registered: start from the default.
    }
    await context.settings.set(WORD_WRAP_KEY, !current);
  },
};

/** The path of the active code tab when its file has a preview. A new, unsaved file has none. */
function previewablePath(context: CommandContext): string | null {
  const tab = context.activeTab();
  if (tab?.kindId !== CODE_KIND_ID) return null;
  const path = tab.instance?.getPath?.() ?? null;
  return path !== null && previewKindFor(path) !== null ? path : null;
}

export const openPreviewCommand: Command = {
  id: 'code.openPreview',
  titleKey: 'editor-code:openPreview',
  enabled: (context) => previewablePath(context) !== null,
  async run(context) {
    const path = previewablePath(context);
    if (path !== null) await openPreview(context, path);
  },
};
