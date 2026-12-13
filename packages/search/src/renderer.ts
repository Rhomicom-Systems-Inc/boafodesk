import type { RendererModule, SidebarViewInstance } from '@boafodesk/contracts';
import { FIND_IN_FILES_VIEW_ID, FindInFilesView } from './find-view';
import { showCommandPalette, showGoToAnything } from './palette';

/** The find in files panel currently mounted in this window, if any. */
let mountedView: FindInFilesView | null = null;

export const rendererModule: RendererModule = {
  id: 'search',
  register(registry) {
    registry.registerTranslations('search', 'en', {
      commandPalette: 'Show command palette',
      goToAnything: 'Go to file',
      goToSymbol: 'Go to symbol in file',
      findInFiles: 'Find in files',
      commandPalettePlaceholder: 'Type a command',
      goToAnythingPlaceholder: 'Type a file name, :line, @symbol or >command',
      noFolderOpen: 'No folder is open',
      noFolderOpenHint: 'Choose this item to open a folder',
      noMatchingFiles: 'No matching files',
      noEditorForLine: 'The active tab cannot go to a line',
      typeLineNumber: 'Type a line number',
      goToLine: 'Go to line {{line}}',
      goToLineColumn: 'Go to line {{line}}, column {{column}}',
      noSymbols: 'The active tab has no symbols',
      noMatchingSymbols: 'No matching symbols',
      symbolLine: 'Line {{line}}',
      symbolPage: 'Page {{page}}',
      queryLabel: 'Search',
      queryPlaceholder: 'Search',
      useRegex: 'Use regular expression',
      matchCase: 'Match case',
      wholeWord: 'Match whole word',
      replaceLabel: 'Replace',
      replacePlaceholder: 'Replace',
      replaceAll: 'Replace all',
      cancel: 'Cancel',
      includeLabel: 'Files to include',
      includePlaceholder: 'Files to include, e.g. src/**, *.md',
      excludeLabel: 'Files to exclude',
      excludePlaceholder: 'Files to exclude, e.g. dist, *.min.js',
      resultsLabel: 'Search results',
      noFolderMessage: 'Open a folder to search in its files.',
      addFolder: 'Add folder',
      searching: 'Searching...',
      noResults: 'No results found.',
      resultOne: '{{count}} result',
      resultMany: '{{count}} results',
      fileOne: '{{count}} file',
      fileMany: '{{count}} files',
      summary: '{{results}} in {{files}}.',
      truncated: 'Showing only the first results. Narrow the search to see the rest.',
      searchFailed: 'Search failed: {{message}}',
      fileLabel: '{{path}}, {{count}} matches',
      matchLabel: 'Line {{line}}: {{text}}',
      replaceConfirm: 'Replace {{results}} in {{files}} with "{{replacement}}"?',
      replaceConfirmDetail: 'The files on disk change. This cannot be undone.',
      replaced: 'Replaced {{results}} in {{files}}.',
      problemsLabel: 'Files not searched or changed',
      problemLine: '{{path}}: {{reason}}',
      moreSkipped: '{{count}} more files were skipped.',
      skip_timeout: 'The pattern took too long on this file, so it was skipped.',
      skip_changed: 'Changed on disk since the search, so it was not replaced.',
      skip_unsaved: 'Has unsaved changes in an open tab, so it was not replaced.',
      skip_notText: 'Not a UTF-8 text file, so it was not replaced.',
    });

    registry.registerSidebarView({
      id: FIND_IN_FILES_VIEW_ID,
      titleKey: 'search:findInFiles',
      order: 20,
      render(host, services) {
        const view = new FindInFilesView(host, services);
        mountedView = view;
        const instance: SidebarViewInstance = {
          dispose() {
            if (mountedView === view) mountedView = null;
            view.dispose();
          },
          focus: () => view.focus(),
        };
        return instance;
      },
    });

    registry.registerCommand({
      id: 'search.commandPalette',
      titleKey: 'search:commandPalette',
      keybinding: 'CmdOrCtrl+Shift+P',
      run: (services) => showCommandPalette(services),
    });
    registry.registerCommand({
      id: 'search.goToAnything',
      titleKey: 'search:goToAnything',
      keybinding: 'CmdOrCtrl+P',
      run: (services) => showGoToAnything(services),
    });
    registry.registerCommand({
      id: 'search.goToSymbol',
      titleKey: 'search:goToSymbol',
      keybinding: 'CmdOrCtrl+Shift+O',
      run: (services) => showGoToAnything(services, '@'),
    });
    registry.registerCommand({
      id: 'search.findInFiles',
      titleKey: 'search:findInFiles',
      keybinding: 'CmdOrCtrl+Shift+F',
      run(services) {
        services.showSidebarView(FIND_IN_FILES_VIEW_ID);
        // The view may mount after the call returns, so focus on the next turn.
        queueMicrotask(() => mountedView?.focus());
      },
    });
  },
};
