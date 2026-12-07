import type { Command, CommandContext, KentedeskApi } from '@kentedesk/contracts';
import {
  addColAfterCommand,
  addColBeforeCommand,
  addRowAfterCommand,
  addRowBeforeCommand,
  insertTableCommand,
} from '@milkdown/kit/preset/gfm';
import type { Command as ProseCommand } from '@milkdown/kit/prose/state';
import { deleteColumn, deleteRow, isInTable } from '@milkdown/kit/prose/tables';
import { callCommand } from '@milkdown/kit/utils';
import type { MarkdownEditor } from './editor';
import { themeSetting } from './settings';
import { controllerOf, type MarkdownController } from './tab-kind';
import { readSetting } from './theme';

/** A new table in source mode: two columns, a header and one row. */
const SOURCE_TABLE = '| Column 1 | Column 2 |\n| -------- | -------- |\n|          |          |\n';

function activeController(context: CommandContext): MarkdownController | undefined {
  const tab = context.activeTab();
  if (!tab || tab.kindId !== 'markdown') return undefined;
  return controllerOf(tab.instance);
}

function isMarkdownTab(context: CommandContext): boolean {
  return context.activeTab()?.kindId === 'markdown';
}

/** True if the active tab is a Markdown tab in live mode with the cursor in a table. */
function inLiveTable(context: CommandContext): boolean {
  const view = activeController(context)?.liveEditor()?.view;
  return view ? isInTable(view.state) : false;
}

function runLive(context: CommandContext, run: (editor: MarkdownEditor) => void): void {
  const editor = activeController(context)?.liveEditor();
  if (!editor) return;
  run(editor);
  editor.view.focus();
}

function proseCommand(command: ProseCommand) {
  return (editor: MarkdownEditor) => {
    const { view } = editor;
    command(view.state, view.dispatch);
  };
}

function tableCommand(id: string, key: string, run: (editor: MarkdownEditor) => void): Command {
  return {
    id,
    titleKey: `editor-md:${key}`,
    enabled: inLiveTable,
    run: (context) => runLive(context, run),
  };
}

export function markdownCommands(getApi: () => KentedeskApi): Command[] {
  return [
    {
      id: 'markdown.toggleSourceMode',
      titleKey: 'editor-md:toggleSourceMode',
      keybinding: 'CmdOrCtrl+/',
      enabled: isMarkdownTab,
      run: (context) => activeController(context)?.toggleSourceMode(),
    },
    {
      id: 'markdown.toggleFocusMode',
      titleKey: 'editor-md:toggleFocusMode',
      enabled: isMarkdownTab,
      run: (context) => activeController(context)?.toggleFocusMode(),
    },
    {
      id: 'markdown.toggleTypewriterMode',
      titleKey: 'editor-md:toggleTypewriterMode',
      enabled: isMarkdownTab,
      run: (context) => activeController(context)?.toggleTypewriterMode(),
    },
    {
      id: 'markdown.insertTable',
      titleKey: 'editor-md:insertTable',
      enabled: isMarkdownTab,
      run: (context) => {
        const controller = activeController(context);
        const live = controller?.liveEditor();
        if (live) {
          live.editor.action(callCommand(insertTableCommand.key, { row: 3, col: 3 }));
          live.view.focus();
          return;
        }
        const source = controller?.sourceEditor();
        if (!source) return;
        const { view } = source;
        const { from, to } = view.state.selection.main;
        const line = view.state.doc.lineAt(from);
        const prefix = line.text.trim() === '' ? '' : '\n\n';
        view.dispatch({
          changes: { from, to, insert: prefix + SOURCE_TABLE },
          selection: { anchor: from + prefix.length + 2 },
          scrollIntoView: true,
        });
        view.focus();
      },
    },
    tableCommand('markdown.addRowBefore', 'addRowBefore', (editor) =>
      editor.editor.action(callCommand(addRowBeforeCommand.key)),
    ),
    tableCommand('markdown.addRowAfter', 'addRowAfter', (editor) =>
      editor.editor.action(callCommand(addRowAfterCommand.key)),
    ),
    tableCommand('markdown.addColumnBefore', 'addColumnBefore', (editor) =>
      editor.editor.action(callCommand(addColBeforeCommand.key)),
    ),
    tableCommand('markdown.addColumnAfter', 'addColumnAfter', (editor) =>
      editor.editor.action(callCommand(addColAfterCommand.key)),
    ),
    tableCommand('markdown.deleteRow', 'deleteRow', proseCommand(deleteRow)),
    tableCommand('markdown.deleteColumn', 'deleteColumn', proseCommand(deleteColumn)),
    {
      id: 'markdown.allowRemoteImages',
      titleKey: 'editor-md:allowRemoteImagesCommand',
      enabled: (context) => activeController(context)?.hasBlockedRemoteImages() ?? false,
      run: (context) => activeController(context)?.allowRemoteImages(),
    },
    {
      id: 'markdown.chooseTheme',
      titleKey: 'editor-md:chooseTheme',
      run: async (context) => {
        const themes = await getApi().invoke('theme:list');
        const current = readSetting(context, themeSetting.key, '');
        const builtIn = context.translate('editor-md:builtInTheme');
        const all = [{ id: '', name: builtIn }, ...themes];
        const chosen = await context.showQuickPick<string>({
          placeholder: context.translate('editor-md:chooseThemePlaceholder'),
          items: (query) => {
            const needle = query.trim().toLowerCase();
            return all
              .filter((theme) => theme.name.toLowerCase().includes(needle))
              .map((theme) => ({
                label: theme.name,
                ...(theme.id === current
                  ? { detail: context.translate('editor-md:currentTheme') }
                  : {}),
                value: theme.id,
              }));
          },
        });
        if (chosen === null) return;
        await context.settings.set(themeSetting.key, chosen);
      },
    },
    {
      id: 'markdown.openThemesFolder',
      titleKey: 'editor-md:openThemesFolder',
      run: async () => {
        await getApi().invoke('theme:openFolder');
      },
    },
  ];
}
