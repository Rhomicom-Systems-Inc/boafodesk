import type { Command, CommandContext, QuickPickItem, ShellInfo } from '@boafodesk/contracts';
import { boafodesk } from './api';
import { terminalStateSchema } from './terminal-kind';

export const TERMINAL_KIND_ID = 'terminal';

/** The folder of the focused terminal tab, when it is a terminal and knows one. */
function activeFolder(context: CommandContext): string | undefined {
  const tab = context.activeTab();
  if (tab?.kindId !== TERMINAL_KIND_ID || !tab.instance) return undefined;
  const state = terminalStateSchema.safeParse(tab.instance.serialize());
  return state.success ? state.data.cwd : undefined;
}

function openSplit(context: CommandContext, split: 'right' | 'below'): void {
  const cwd = activeFolder(context);
  context.openTab(TERMINAL_KIND_ID, cwd ? { cwd } : undefined, { split });
}

export const terminalCommands: readonly Command[] = [
  {
    id: 'terminal.new',
    titleKey: 'terminal:newTerminal',
    keybinding: 'Ctrl+Shift+`',
    run: (context) => void context.openTab(TERMINAL_KIND_ID),
  },
  {
    id: 'terminal.newWithShell',
    titleKey: 'terminal:newTerminalWithShell',
    async run(context) {
      let shells: readonly ShellInfo[];
      try {
        shells = await boafodesk().invoke('pty:shells');
      } catch (error) {
        context.showStatus(
          context.translate('terminal:shellsFailed', {
            message: error instanceof Error ? error.message : String(error),
          }),
        );
        return;
      }
      const picked = await context.showQuickPick<string>({
        placeholder: context.translate('terminal:chooseShell'),
        items: (query): readonly QuickPickItem<string>[] => {
          const needle = query.trim().toLowerCase();
          return shells
            .filter((shell) => shell.name.toLowerCase().includes(needle))
            .map((shell) => ({ label: shell.name, value: shell.id }));
        },
      });
      if (picked) context.openTab(TERMINAL_KIND_ID, { shellId: picked });
    },
  },
  {
    id: 'terminal.splitRight',
    titleKey: 'terminal:splitRight',
    keybinding: 'Ctrl+Shift+5',
    run: (context) => openSplit(context, 'right'),
  },
  {
    id: 'terminal.splitDown',
    titleKey: 'terminal:splitDown',
    run: (context) => openSplit(context, 'below'),
  },
];
