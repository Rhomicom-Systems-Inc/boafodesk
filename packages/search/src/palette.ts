import type {
  BoafodeskApi,
  QuickPickItem,
  RevealLocation,
  TextLocation,
  WorkbenchServices,
} from '@boafodesk/contracts';
import { isPageLocation } from '@boafodesk/contracts';
import { FileIndex } from './file-index';
import { fuzzyMatch, fuzzyMatchPath, rankFuzzy } from './fuzzy';
import { formatKeybinding, isMacPlatform } from './keybinding';
import { parseGoToQuery } from './query-parser';

/** Most rows shown in a quick pick, so a huge project stays quick to draw. */
export const MAX_ITEMS = 100;

/** What choosing a row does. */
export type Choice =
  | { readonly type: 'none' }
  | { readonly type: 'addFolder' }
  | { readonly type: 'command'; readonly id: string }
  | { readonly type: 'file'; readonly path: string; readonly location?: TextLocation }
  | { readonly type: 'reveal'; readonly location: RevealLocation };

const tr = (services: WorkbenchServices, key: string, values?: Record<string, string | number>) =>
  services.translate(`search:${key}`, values);

function info(label: string): QuickPickItem<Choice> {
  return { label, value: { type: 'none' } };
}

function joinPath(root: string, relative: string): string {
  const separator = root.includes('\\') && !root.includes('/') ? '\\' : '/';
  const tail = separator === '\\' ? relative.replaceAll('/', '\\') : relative;
  return root.endsWith(separator) ? root + tail : root + separator + tail;
}

function folderName(root: string): string {
  const parts = root.split(/[\\/]/).filter((part) => part !== '');
  return parts[parts.length - 1] ?? root;
}

/** Commands the user can run now, ranked against `query`. */
export function commandItems(services: WorkbenchServices, query: string): QuickPickItem<Choice>[] {
  const isMac = isMacPlatform();
  const entries = services
    .listCommands()
    .filter((command) => command.enabled?.(services) !== false)
    .map((command) => ({ command, label: services.translate(command.titleKey) }))
    .sort((a, b) => a.label.localeCompare(b.label));
  return rankFuzzy(entries, query, (entry) => entry.label, fuzzyMatch)
    .slice(0, MAX_ITEMS)
    .map(({ item }) => ({
      label: item.label,
      ...(item.command.keybinding
        ? { detail: formatKeybinding(item.command.keybinding, isMac) }
        : {}),
      value: { type: 'command', id: item.command.id },
    }));
}

function boafodesk(): BoafodeskApi {
  return (window as unknown as { boafodesk: BoafodeskApi }).boafodesk;
}

const indexes = new WeakMap<WorkbenchServices, FileIndex>();

function fileIndexFor(services: WorkbenchServices): FileIndex {
  let index = indexes.get(services);
  if (!index) {
    const created = new FileIndex((root) => boafodesk().invoke('search:listFiles', { root }));
    services.projects.onChange(() => created.invalidate());
    indexes.set(services, created);
    index = created;
  }
  return index;
}

async function fileItems(
  services: WorkbenchServices,
  query: string,
  line: number | undefined,
  column: number | undefined,
): Promise<QuickPickItem<Choice>[]> {
  const roots = services.projects.list();
  if (roots.length === 0) {
    return [
      {
        label: tr(services, 'noFolderOpen'),
        detail: tr(services, 'noFolderOpenHint'),
        value: { type: 'addFolder' },
      },
    ];
  }
  const files = await fileIndexFor(services).files(roots);
  const location: TextLocation | undefined =
    line === undefined ? undefined : { line, ...(column !== undefined ? { column } : {}) };
  const ranked =
    query === ''
      ? files.slice(0, MAX_ITEMS).map((item) => ({ item }))
      : rankFuzzy(files, query, (file) => file.relative, fuzzyMatchPath).slice(0, MAX_ITEMS);
  if (ranked.length === 0) return [info(tr(services, 'noMatchingFiles'))];
  return ranked.map(({ item }) => ({
    label: item.relative,
    detail: folderName(item.root),
    value: {
      type: 'file',
      path: joinPath(item.root, item.relative),
      ...(location ? { location } : {}),
    },
  }));
}

function lineItems(
  services: WorkbenchServices,
  line: number | null,
  column: number | undefined,
): QuickPickItem<Choice>[] {
  const instance = services.activeTab()?.instance;
  if (!instance?.reveal) return [info(tr(services, 'noEditorForLine'))];
  if (line === null) return [info(tr(services, 'typeLineNumber'))];
  const location: TextLocation = { line, ...(column !== undefined ? { column } : {}) };
  return [
    {
      label:
        column === undefined
          ? tr(services, 'goToLine', { line })
          : tr(services, 'goToLineColumn', { line, column }),
      value: { type: 'reveal', location },
    },
  ];
}

function symbolItems(services: WorkbenchServices, query: string): QuickPickItem<Choice>[] {
  const instance = services.activeTab()?.instance;
  const symbols = instance?.getSymbols?.();
  if (!symbols || !instance?.reveal) return [info(tr(services, 'noSymbols'))];
  const ranked = rankFuzzy(symbols, query, (symbol) => symbol.name, fuzzyMatch).slice(0, MAX_ITEMS);
  if (ranked.length === 0) return [info(tr(services, 'noMatchingSymbols'))];
  return ranked.map(({ item }) => ({
    label: item.name,
    detail: isPageLocation(item.location)
      ? tr(services, 'symbolPage', { page: item.location.page })
      : tr(services, 'symbolLine', { line: item.location.line }),
    value: { type: 'reveal', location: item.location },
  }));
}

async function act(services: WorkbenchServices, choice: Choice): Promise<void> {
  switch (choice.type) {
    case 'none':
      return;
    case 'addFolder':
      await services.projects.add();
      return;
    case 'command':
      await services.runCommand(choice.id);
      return;
    case 'file':
      await services.openFile(
        choice.path,
        choice.location ? { location: choice.location } : undefined,
      );
      return;
    case 'reveal': {
      const instance = services.activeTab()?.instance;
      instance?.reveal?.(choice.location);
      instance?.focus?.();
      return;
    }
  }
}

/** Shows the command palette: every enabled command, fuzzy-ranked. */
export async function showCommandPalette(services: WorkbenchServices): Promise<void> {
  const choice = await services.showQuickPick<Choice>({
    placeholder: tr(services, 'commandPalettePlaceholder'),
    items: (query) => commandItems(services, query),
  });
  if (choice) await act(services, choice);
}

/** Shows go to anything: files, ":line", "@symbol" and ">command", chosen by the first character. */
export async function showGoToAnything(
  services: WorkbenchServices,
  initialQuery = '',
): Promise<void> {
  fileIndexFor(services).refreshStale(services.projects.list());
  const choice = await services.showQuickPick<Choice>({
    placeholder: tr(services, 'goToAnythingPlaceholder'),
    initialQuery,
    items: (text) => {
      const parsed = parseGoToQuery(text);
      switch (parsed.kind) {
        case 'command':
          return commandItems(services, parsed.query);
        case 'symbol':
          return symbolItems(services, parsed.query);
        case 'line':
          return lineItems(services, parsed.line, parsed.column);
        case 'file':
          return fileItems(services, parsed.query, parsed.line, parsed.column);
      }
    },
  });
  if (choice) await act(services, choice);
}
