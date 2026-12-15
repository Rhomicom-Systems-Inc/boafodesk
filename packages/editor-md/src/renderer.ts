import { type BoafodeskApi, LARGE_FILE_BYTES, type RendererModule } from '@boafodesk/contracts';
import { markdownCommands } from './commands';
import { registerExportRenderer } from './export/renderer';
import { runMermaidExclusive } from './live/mermaid';
import { remoteImagesSetting, themeSetting } from './settings';
import { installSpikeHook } from './spike/hook';
import { restoreMarkdownState } from './state';
import { controllerOf, markdownTabKind } from './tab-kind';

export { markdownTabKind } from './tab-kind';

export const MARKDOWN_EXTENSIONS = ['md', 'markdown', 'mdown', 'mkd', 'mkdn'] as const;

const translations = {
  untitled: 'Untitled',
  loading: 'Loading file',
  loadFailed: 'The editor could not start: {{message}}',
  looksBinary: 'This file looks binary, so it is not opened as Markdown.',
  openInBinaryView: 'Open in binary view',
  editorLabel: 'Markdown document',
  sourceLabel: 'Markdown source',
  mathSource: 'Formula source',
  diagram: 'Diagram',
  diagramError: 'The diagram could not be drawn: {{message}}',
  remoteImageBlocked: 'Remote image not loaded: {{name}}',
  allowRemoteImages: 'Allow remote images',
  imageNeedsSave: 'Save the document to show the image {{name}}',
  imageUnavailable: 'This image cannot be shown: {{name}}',
  imageNotFound: 'Image not found: {{name}}',
  saveBeforeImages: 'Save the document first, then add images.',
  imageSaveFailed: 'The image could not be saved: {{message}}',
  settingFailed: 'The setting could not be saved: {{message}}',
  wordCount: '{{words}} words, {{characters}} characters',
  selectionCount: '({{words}} words, {{characters}} characters selected)',
  changedOnDisk: 'This file changed on disk.',
  deletedOnDisk: 'This file was deleted on disk.',
  reload: 'Reload',
  keepMine: 'Keep my version',
  keep: 'Keep',
  closeTab: 'Close tab',
  closeFailed: 'Could not close the tab: {{message}}',
  reloadFailed: 'The file could not be reloaded: {{message}}',
  saveConflict: 'This file changed on disk since you opened it.',
  saveConflictDetail: 'Overwrite it with your version?',
  overwrite: 'Overwrite',
  cancel: 'Cancel',
  saveFailed: 'The file could not be saved: {{message}}',
  notLoaded: 'The document has not loaded, so it was not saved.',
  largeFileSourceMode: 'This file is over 5 MB, so it opens in source mode only.',
  themeFailed: 'The Markdown theme could not be loaded: {{message}}',
  toggleSourceMode: 'Markdown: Toggle source mode',
  toggleFocusMode: 'Markdown: Toggle focus mode',
  toggleTypewriterMode: 'Markdown: Toggle typewriter mode',
  insertTable: 'Markdown: Insert table',
  allowRemoteImagesCommand: 'Markdown: Allow remote images in this document',
  addRowBefore: 'Markdown: Add row above',
  addRowAfter: 'Markdown: Add row below',
  addColumnBefore: 'Markdown: Add column before',
  addColumnAfter: 'Markdown: Add column after',
  deleteRow: 'Markdown: Delete row',
  deleteColumn: 'Markdown: Delete column',
  chooseTheme: 'Markdown: Choose theme',
  chooseThemePlaceholder: 'Choose a Markdown theme',
  builtInTheme: 'Built-in',
  currentTheme: 'current',
  openThemesFolder: 'Markdown: Open themes folder',
  settingTheme: 'Markdown theme',
  settingRemoteImages: 'Files and folders that may load remote images',
};

function preloadApi(): BoafodeskApi {
  return (window as unknown as { boafodesk: BoafodeskApi }).boafodesk;
}

export const rendererModule: RendererModule = {
  id: 'editor-md',
  register(registry) {
    registry.registerTabKind(markdownTabKind);
    registry.registerTranslations('editor-md', 'en', translations);
    registry.registerSetting(themeSetting);
    registry.registerSetting(remoteImagesSetting);
    for (const command of markdownCommands(preloadApi)) registry.registerCommand(command);
    registry.registerFileHandler({
      kindId: 'markdown',
      extensions: MARKDOWN_EXTENSIONS,
      priority: 10,
      maxBytes: LARGE_FILE_BYTES,
      // A file that looks binary opens in the binary view instead (M5.16).
      readsText: true,
      createInit: (path, location) => ({ path, ...(location ? { location } : {}) }),
      pathOf: (state) => {
        try {
          return restoreMarkdownState(state).path;
        } catch {
          return null;
        }
      },
    });
    registerExportRenderer(registry, {
      exclusive: runMermaidExclusive,
      ready: (instance) => controllerOf(instance)?.loaded === true,
    });
    if (typeof window !== 'undefined') installSpikeHook(window);
  },
};
