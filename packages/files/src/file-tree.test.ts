// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FileTooLargeError,
  unavailableWorkbenchServices,
  type FolderEntry,
  type BoafodeskApi,
  type WorkbenchServices,
} from '@boafodesk/contracts';
import {
  baseName,
  FileTree,
  FOCUS_REFRESH_DELAY_MS,
  fileTreeStrings,
  joinPath,
  PEEK_DELAY_MS,
  refreshFilesCommand,
} from './file-tree';

const listings: Record<string, FolderEntry[]> = {
  '/p': [
    { name: 'docs', isDirectory: true },
    { name: 'src', isDirectory: true },
    { name: 'README.md', isDirectory: false },
  ],
  '/p/docs': [{ name: 'guide.md', isDirectory: false }],
  '/p/src': [
    { name: 'main.ts', isDirectory: false },
    { name: 'renderer.ts', isDirectory: false },
  ],
  '/q': [{ name: 'notes.txt', isDirectory: false }],
  '/empty': [],
};

function fakeApi(): BoafodeskApi & { listCalls: string[] } {
  const listCalls: string[] = [];
  return {
    listCalls,
    windowId: 1,
    platform: 'darwin',
    invoke: ((channel: string, request: { path: string }) => {
      if (channel !== 'folder:list') return Promise.reject(new Error(`Unexpected ${channel}`));
      listCalls.push(request.path);
      const entries = listings[request.path];
      return entries ? Promise.resolve(entries) : Promise.reject(new Error('denied'));
    }) as BoafodeskApi['invoke'],
    on: () => () => undefined,
    grantDroppedFiles: () => Promise.resolve([]),
  };
}

const t = (key: string, values?: Record<string, string | number>): string =>
  values ? `${key} ${JSON.stringify(values)}` : key;

let host: HTMLElement;
let api: ReturnType<typeof fakeApi>;
let folders: string[];
let projectListeners: Array<(folders: readonly string[]) => void>;
let services: WorkbenchServices;
let openFile: ReturnType<typeof vi.fn>;
let openFileWith: ReturnType<typeof vi.fn>;
let showStatus: ReturnType<typeof vi.fn>;
let removeProject: ReturnType<typeof vi.fn>;
let tree: FileTree;

function items(): HTMLLIElement[] {
  return [...host.querySelectorAll<HTMLLIElement>('li[role="treeitem"]')];
}

function names(): string[] {
  return items().map((li) => li.querySelector('.kd-files-row')?.textContent ?? '');
}

function item(path: string): HTMLLIElement {
  const found = host.querySelector<HTMLLIElement>(`li[data-path="${path}"]`);
  if (!found) throw new Error(`No item for ${path}`);
  return found;
}

function press(key: string): void {
  const target = document.activeElement ?? host;
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  api = fakeApi();
  folders = ['/p', '/q'];
  projectListeners = [];
  openFile = vi.fn(() => Promise.resolve());
  openFileWith = vi.fn(() => Promise.resolve());
  showStatus = vi.fn();
  removeProject = vi.fn(() => Promise.resolve());
  services = unavailableWorkbenchServices({
    openFile: openFile as WorkbenchServices['openFile'],
    openFileWith: openFileWith as WorkbenchServices['openFileWith'],
    showStatus: showStatus as WorkbenchServices['showStatus'],
    projects: {
      list: () => folders,
      add: () => Promise.resolve(null),
      remove: removeProject as WorkbenchServices['projects']['remove'],
      onChange: (listener) => {
        projectListeners.push(listener);
        return () => undefined;
      },
    },
  });
  tree = new FileTree(host, services, t, api);
});

afterEach(() => {
  tree.dispose();
  host.remove();
});

describe('path helpers', () => {
  it('joins with the separator the folder uses', () => {
    expect(joinPath('/a', 'b')).toBe('/a/b');
    expect(joinPath('/', 'b')).toBe('/b');
    expect(joinPath('C:\\work', 'b')).toBe('C:\\work\\b');
    expect(joinPath('C:\\', 'b')).toBe('C:\\b');
  });

  it('names a folder by its last part', () => {
    expect(baseName('/a/b')).toBe('b');
    expect(baseName('C:\\x\\y\\')).toBe('y');
    expect(baseName('/')).toBe('/');
  });
});

describe('FileTree', () => {
  it('shows project folders as an accessible tree', () => {
    const treeEl = host.querySelector('[role="tree"]');
    expect(treeEl?.getAttribute('aria-label')).toBe('files:treeLabel');
    expect(names()).toEqual(['p', 'q']);
    const first = item('/p');
    expect(first.getAttribute('aria-expanded')).toBe('false');
    expect(first.getAttribute('aria-level')).toBe('1');
    expect(first.getAttribute('aria-setsize')).toBe('2');
    expect(first.tabIndex).toBe(0);
    expect(item('/q').tabIndex).toBe(-1);
    const label = document.getElementById(first.getAttribute('aria-labelledby') ?? '');
    expect(label?.textContent).toBe('p');
    for (const button of host.querySelectorAll('button')) {
      expect(button.textContent).not.toBe('');
    }
  });

  it('shows the empty state without folders', () => {
    projectListeners.forEach((listener) => listener([]));
    expect(host.querySelector<HTMLElement>('.kd-files-empty')?.hidden).toBe(false);
    expect(host.querySelector<HTMLElement>('[role="tree"]')?.hidden).toBe(true);
    expect(host.querySelector<HTMLButtonElement>('button:nth-of-type(3)')?.disabled).toBe(true);
  });

  it('loads children when a folder opens and moves with arrow keys', async () => {
    tree.focus();
    expect(document.activeElement).toBe(item('/p'));
    press('ArrowRight');
    await settle();
    expect(item('/p').getAttribute('aria-expanded')).toBe('true');
    expect(names()).toEqual(['p', 'docs', 'src', 'README.md', 'q']);
    expect(item('/p/docs').getAttribute('aria-level')).toBe('2');
    expect(item('/p').querySelector('[role="group"]')).not.toBeNull();

    press('ArrowRight');
    expect(document.activeElement).toBe(item('/p/docs'));
    press('ArrowDown');
    press('ArrowDown');
    expect(document.activeElement).toBe(item('/p/README.md'));
    press('End');
    expect(document.activeElement).toBe(item('/q'));
    press('Home');
    expect(document.activeElement).toBe(item('/p'));
    press('ArrowDown');
    press('ArrowLeft');
    expect(document.activeElement).toBe(item('/p'));
    press('ArrowLeft');
    expect(item('/p').getAttribute('aria-expanded')).toBe('false');
    expect(names()).toEqual(['p', 'q']);
  });

  it('opens a file with Enter and reports failures', async () => {
    tree.focus();
    press('ArrowRight');
    await settle();
    press('End');
    press('ArrowUp');
    expect(document.activeElement).toBe(item('/p/README.md'));
    press('Enter');
    expect(openFile).toHaveBeenCalledWith('/p/README.md', { preview: true });

    openFile.mockImplementationOnce(() => Promise.reject(new Error('no handler')));
    press('Enter');
    await settle();
    expect(showStatus).toHaveBeenCalledWith(expect.stringContaining('files:openFailed'));
  });

  it('opens folders and files with Space', async () => {
    tree.focus();
    press(' ');
    await settle();
    expect(item('/p').getAttribute('aria-expanded')).toBe('true');
    press('End');
    press('ArrowUp');
    expect(document.activeElement).toBe(item('/p/README.md'));
    press(' ');
    expect(openFile).toHaveBeenCalledWith('/p/README.md', { preview: true });
  });

  describe('showing files while moving with the keyboard', () => {
    const peek = { preview: true, peek: true };

    beforeEach(async () => {
      tree.focus();
      press('ArrowRight');
      await settle();
      vi.useFakeTimers();
    });
    afterEach(() => vi.useRealTimers());

    it('shows the file the selection stops at, and not the ones passed or folders', () => {
      press('ArrowDown');
      vi.advanceTimersByTime(PEEK_DELAY_MS);
      expect(document.activeElement).toBe(item('/p/docs'));
      expect(openFile).not.toHaveBeenCalled();
      press('End');
      press('ArrowUp');
      expect(document.activeElement).toBe(item('/p/README.md'));
      vi.advanceTimersByTime(PEEK_DELAY_MS - 1);
      expect(openFile).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(openFile.mock.calls).toEqual([['/p/README.md', peek]]);
      expect(document.activeElement).toBe(item('/p/README.md'));
    });

    it('shows a file found by typing', () => {
      press('r');
      vi.advanceTimersByTime(PEEK_DELAY_MS);
      expect(openFile.mock.calls).toEqual([['/p/README.md', peek]]);
    });

    it('shows nothing once the user opened the file, moved on or left the tree', () => {
      press('r');
      press('Enter');
      vi.advanceTimersByTime(PEEK_DELAY_MS);
      expect(openFile.mock.calls).toEqual([['/p/README.md', { preview: true }]]);
      press('ArrowUp');
      press('ArrowDown');
      press('ArrowUp');
      vi.advanceTimersByTime(PEEK_DELAY_MS);
      press('ArrowDown');
      host.querySelector('button')?.focus();
      vi.advanceTimersByTime(PEEK_DELAY_MS);
      expect(openFile).toHaveBeenCalledTimes(1);
    });

    it('logs a file it cannot show and leaves the status bar alone', async () => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      openFile.mockRejectedValueOnce(new Error('gone'));
      press('r');
      await vi.advanceTimersByTimeAsync(PEEK_DELAY_MS);
      expect(log).toHaveBeenCalledTimes(1);
      expect(showStatus).not.toHaveBeenCalled();
      log.mockRestore();
    });
  });

  it('opens folders and files on click', async () => {
    item('/p').querySelector<HTMLElement>('.kd-files-row')?.click();
    await settle();
    item('/p/src').querySelector<HTMLElement>('.kd-files-row')?.click();
    await settle();
    item('/p/src/main.ts').querySelector<HTMLElement>('.kd-files-row')?.click();
    expect(openFile).toHaveBeenCalledWith('/p/src/main.ts', { preview: true });
    expect(item('/p/src/main.ts').getAttribute('aria-selected')).toBe('true');
  });

  it('opens a file in a tab of its own on double-click, and leaves folders to the clicks', async () => {
    const doubleClick = (path: string) =>
      item(path)
        .querySelector('.kd-files-row')
        ?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    doubleClick('/p');
    expect(openFile).not.toHaveBeenCalled();
    tree.focus();
    press('ArrowRight');
    await settle();
    doubleClick('/p/README.md');
    expect(openFile).toHaveBeenCalledWith('/p/README.md', { preview: false });
  });

  it('reloads a folder each time it opens and reopens open subfolders', async () => {
    tree.focus();
    press('ArrowRight');
    await settle();
    item('/p/docs').querySelector<HTMLElement>('.kd-files-row')?.click();
    await settle();
    item('/p').querySelector<HTMLElement>('.kd-files-row')?.click();
    item('/p').querySelector<HTMLElement>('.kd-files-row')?.click();
    await settle();
    await settle();
    expect(api.listCalls).toEqual(['/p', '/p/docs', '/p', '/p/docs']);
    expect(names()).toContain('guide.md');
  });

  it('jumps by typed letters', async () => {
    tree.focus();
    press('ArrowRight');
    await settle();
    const now = vi.spyOn(Date, 'now').mockReturnValue(10_000);
    press('r');
    expect(document.activeElement).toBe(item('/p/README.md'));
    press('e');
    expect(document.activeElement).toBe(item('/p/README.md'));
    // Space in the middle of a typed name is part of the name, not "open".
    press(' ');
    expect(openFile).not.toHaveBeenCalled();
    now.mockReturnValue(20_000);
    press('q');
    expect(document.activeElement).toBe(item('/q'));
    now.mockRestore();
  });

  it('reports a folder that cannot be read and closes it', async () => {
    projectListeners.forEach((listener) => listener(['/denied']));
    tree.focus();
    press('ArrowRight');
    await settle();
    expect(showStatus).toHaveBeenCalledWith(expect.stringContaining('files:listFailed'));
    expect(item('/denied').getAttribute('aria-expanded')).toBe('false');
  });

  it('follows project changes and keeps open folders open', async () => {
    tree.focus();
    press('ArrowRight');
    await settle();
    projectListeners.forEach((listener) => listener(['/q', '/p']));
    expect(names()).toEqual(['q', 'p', 'docs', 'src', 'README.md']);
    projectListeners.forEach((listener) => listener(['/q']));
    expect(names()).toEqual(['q']);
  });

  it('removes the project folder of the selected item with root-named aria-label', async () => {
    tree.focus();
    press('ArrowRight');
    await settle();
    press('ArrowDown');
    const remove = [...host.querySelectorAll('button')].find(
      (b) => b.textContent === 'files:removeFolder',
    );
    expect(remove?.getAttribute('aria-label')).toBe('files:removeFolderNamed {"name":"p"}');
    remove?.click();
    await settle();
    expect(removeProject).toHaveBeenCalledWith('/p');
  });

  it('supports arrow, Home, and End navigation in the toolbar', () => {
    const buttons = [...host.querySelectorAll<HTMLButtonElement>('[role="toolbar"] button')];
    expect(buttons.map((b) => b.textContent)).toEqual([
      'files:addFolder',
      'files:refresh',
      'files:removeFolder',
    ]);
    buttons[0]!.focus();
    press('ArrowRight');
    expect(document.activeElement).toBe(buttons[1]);
    press('ArrowRight');
    expect(document.activeElement).toBe(buttons[2]);
    press('ArrowRight');
    expect(document.activeElement).toBe(buttons[0]);
    press('End');
    expect(document.activeElement).toBe(buttons[2]);
    press('Home');
    expect(document.activeElement).toBe(buttons[0]);
    press('ArrowLeft');
    expect(document.activeElement).toBe(buttons[2]);
  });

  it('renders an empty-folder row and SVG icons with aria-hidden', async () => {
    const firstSvg = item('/p').querySelectorAll('svg');
    expect(firstSvg.length).toBe(2);
    for (const svg of firstSvg) expect(svg.getAttribute('aria-hidden')).toBe('true');

    projectListeners.forEach((listener) => listener(['/empty']));
    tree.focus();
    press('ArrowRight');
    await settle();
    const emptyRow = item('/empty').querySelector<HTMLLIElement>('.kd-files-empty-folder');
    expect(emptyRow?.getAttribute('role')).toBe('presentation');
    expect(emptyRow?.textContent).toBe('files:emptyFolder');
    emptyRow?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    expect(item('/empty').getAttribute('aria-expanded')).toBe('true');
  });

  describe('refresh', () => {
    const original = structuredClone(listings);
    afterEach(() => {
      for (const key of Object.keys(listings)) delete listings[key];
      Object.assign(listings, structuredClone(original));
    });

    async function openSrc(): Promise<void> {
      tree.focus();
      press('ArrowRight');
      await settle();
      item('/p/src').querySelector<HTMLElement>('.kd-files-row')?.click();
      await settle();
    }

    it('shows files added and removed on disk and keeps the selection', async () => {
      await openSrc();
      item('/p/src/main.ts').querySelector<HTMLElement>('.kd-files-row')?.click();
      listings['/p/src'] = [
        { name: 'added.ts', isDirectory: false },
        { name: 'main.ts', isDirectory: false },
      ];
      listings['/p'] = listings['/p']!.filter((entry) => entry.name !== 'README.md');
      api.listCalls.length = 0;
      await tree.refresh();
      expect(api.listCalls.sort()).toEqual(['/p', '/p/src']);
      expect(names()).toEqual(['p', 'docs', 'src', 'added.ts', 'main.ts', 'q']);
      expect(item('/p/src/main.ts').getAttribute('aria-selected')).toBe('true');
      expect(document.activeElement).toBe(item('/p/src/main.ts'));
    });

    it('selects the closest folder left when the selected item is gone', async () => {
      await openSrc();
      item('/p/src/renderer.ts').querySelector<HTMLElement>('.kd-files-row')?.click();
      listings['/p'] = listings['/p']!.filter((entry) => entry.name !== 'src');
      await tree.refresh();
      expect(names()).toEqual(['p', 'docs', 'README.md', 'q']);
      expect(document.activeElement).toBe(item('/p'));
    });

    it('does not take focus when the tree did not have it', async () => {
      await openSrc();
      const outside = document.createElement('button');
      document.body.append(outside);
      outside.focus();
      listings['/p/src'] = [{ name: 'other.ts', isDirectory: false }];
      await tree.refresh();
      expect(document.activeElement).toBe(outside);
      outside.remove();
    });

    it('reports a project folder that went away once and closes it', async () => {
      await openSrc();
      delete listings['/p'];
      await tree.refresh();
      expect(showStatus).toHaveBeenCalledTimes(1);
      expect(item('/p').getAttribute('aria-expanded')).toBe('false');
      await tree.refresh();
      expect(showStatus).toHaveBeenCalledTimes(1);
    });

    it('refreshes after the window gets focus, once for quick switches', async () => {
      await openSrc();
      vi.useFakeTimers();
      try {
        api.listCalls.length = 0;
        window.dispatchEvent(new Event('focus'));
        window.dispatchEvent(new Event('focus'));
        await vi.advanceTimersByTimeAsync(FOCUS_REFRESH_DELAY_MS);
        expect(api.listCalls.sort()).toEqual(['/p', '/p/src']);
      } finally {
        vi.useRealTimers();
      }
    });

    it('runs from the Refresh button and the palette command', async () => {
      await openSrc();
      api.listCalls.length = 0;
      [...host.querySelectorAll('button')].find((b) => b.textContent === 'files:refresh')?.click();
      await settle();
      expect(api.listCalls.sort()).toEqual(['/p', '/p/src']);
      api.listCalls.length = 0;
      await refreshFilesCommand.run(services);
      expect(api.listCalls.sort()).toEqual(['/p', '/p/src']);
    });

    it('stops listening when disposed', async () => {
      await openSrc();
      tree.dispose();
      api.listCalls.length = 0;
      await refreshFilesCommand.run(services);
      window.dispatchEvent(new Event('focus'));
      await new Promise((resolve) => setTimeout(resolve, FOCUS_REFRESH_DELAY_MS + 20));
      expect(api.listCalls).toEqual([]);
    });
  });

  it('has an English string for every key it uses', () => {
    const source = FileTree.toString();
    const used = [...source.matchAll(/files:(\w+)/g)].map((match) => match[1]);
    for (const key of used) expect(fileTreeStrings).toHaveProperty(key as string);
  });
});

describe('context menu', () => {
  const request = (target: Element | null) => ({
    target,
    x: 0,
    y: 0,
    source: 'mouse' as const,
    shiftKey: false,
  });

  it('offers Reveal and Copy path for an item, and the edit menu elsewhere', async () => {
    await settle();
    const invoke = vi.fn(() => Promise.resolve());
    api.invoke = invoke as unknown as BoafodeskApi['invoke'];

    const menu = tree.contextMenu(request(item('/q').querySelector('.kd-files-row')));
    if (!Array.isArray(menu)) throw new Error('Expected menu items');
    expect(menu.map((entry) => ('label' in entry ? entry.label : entry.type))).toEqual([
      'files:revealInFinder',
      'files:copyPath',
    ]);
    expect(item('/q').getAttribute('aria-selected')).toBe('true');
    await (menu[0] && 'run' in menu[0] ? menu[0].run?.() : undefined);
    expect(invoke).toHaveBeenCalledWith('file:reveal', { path: '/q' });
    await (menu[1] && 'run' in menu[1] ? menu[1].run?.() : undefined);
    expect(invoke).toHaveBeenCalledWith('clipboard:writeText', { text: '/q' });

    expect(tree.contextMenu(request(host.querySelector('button')))).toBe('edit');
  });

  it('offers Open with for a file only, and reports a file that is too large as it is', async () => {
    tree.focus();
    press('ArrowRight');
    await settle();
    const menu = tree.contextMenu(request(item('/p/README.md').querySelector('.kd-files-row')));
    if (!Array.isArray(menu)) throw new Error('Expected menu items');
    expect(menu.map((entry) => ('label' in entry ? entry.label : entry.type))).toEqual([
      'files:revealInFinder',
      'files:openInNewTab',
      'files:openWith',
      'files:copyPath',
    ]);
    await (menu[1] && 'run' in menu[1] ? menu[1].run?.() : undefined);
    expect(openFile).toHaveBeenLastCalledWith('/p/README.md', { preview: false });
    await (menu[2] && 'run' in menu[2] ? menu[2].run?.() : undefined);
    expect(openFileWith).toHaveBeenCalledWith('/p/README.md');

    openFile.mockImplementationOnce(() =>
      Promise.reject(new FileTooLargeError('/p/README.md', 'pdf', 10, 'Too large: README.md')),
    );
    item('/p/README.md').focus();
    press('Enter');
    await settle();
    expect(showStatus).toHaveBeenCalledWith('Too large: README.md');
  });

  it('says so when the file manager cannot show the item', async () => {
    await settle();
    api.invoke = (() => Promise.reject(new Error('denied'))) as BoafodeskApi['invoke'];
    const menu = tree.contextMenu(request(item('/p')));
    if (!Array.isArray(menu)) throw new Error('Expected menu items');
    await (menu[0] && 'run' in menu[0] ? menu[0].run?.() : undefined);
    expect(showStatus).toHaveBeenCalledWith('files:revealFailed {"name":"p","message":"denied"}');
  });
});
