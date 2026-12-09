// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import type { RemoteEntry } from '@boafodesk/contracts';
import { joinRemotePath, parentRemotePath, resolveTypedPath } from '../paths';
import { drag, entry, FakeDataTransfer, flush, key, translate } from './fake-api';
import { FilePane, PANE_DRAG_TYPE, type FilePaneOptions, type PaneSide } from './file-pane';

const folders = new Map<string, RemoteEntry[]>([
  ['/srv', [entry('a.txt'), entry('docs', 'directory'), entry('b.txt')]],
  ['/srv/docs', [entry('x.md')]],
  ['/', [entry('srv', 'directory')]],
]);

interface Recorded {
  received: string[][];
  files: File[][];
  opened: string[];
  deleted: number;
  navigated: string[];
}

function makePane(
  side: PaneSide,
  extra: Partial<FilePaneOptions> = {},
): { pane: FilePane; log: Recorded } {
  const log: Recorded = { received: [], files: [], opened: [], deleted: 0, navigated: [] };
  const pane = new FilePane({
    side,
    t: translate,
    label: `${side} files`,
    pathLabel: `${side} folder`,
    source: {
      list: async (path) => {
        const entries = folders.get(path);
        if (!entries) throw new Error(`No such folder: ${path}`);
        // Folders first, as main sorts them.
        return {
          path,
          entries: [...entries].sort((a, b) =>
            a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'directory' ? -1 : 1,
          ),
        };
      },
      join: joinRemotePath,
      parent: parentRemotePath,
      isRoot: (path) => path === '/',
      resolveTyped: resolveTypedPath,
    },
    receive: (paths) => log.received.push(paths),
    receiveFiles: (files) => log.files.push(files),
    openFile: (path) => log.opened.push(path),
    deleteSelection: () => (log.deleted += 1),
    navigated: (path) => log.navigated.push(path),
    ...extra,
  });
  document.body.append(pane.element);
  return { pane, log };
}

const items = (pane: FilePane): HTMLElement[] => [
  ...pane.element.querySelectorAll<HTMLElement>('[role=option]'),
];
const names = (pane: FilePane): string[] =>
  items(pane).map((item) => item.querySelector('.kd-transfer-col-name')?.textContent ?? '');
const list = (pane: FilePane): HTMLElement => pane.element.querySelector('[role=listbox]')!;

afterEach(() => {
  document.body.replaceChildren();
});

describe('FilePane', () => {
  it('lists folders first with name, size and modified columns', async () => {
    const { pane, log } = makePane('remote');
    expect(await pane.navigate('/srv')).toBe(true);
    expect(names(pane)).toEqual(['docs/', 'a.txt', 'b.txt']);
    expect(items(pane)[1]?.querySelector('.kd-transfer-col-size')?.textContent).toBe('10 B');
    expect(log.navigated).toEqual(['/srv']);
    expect(pane.element.querySelector<HTMLInputElement>('input')?.value).toBe('/srv');
  });

  it('moves, extends and toggles the selection with the keyboard', async () => {
    const { pane } = makePane('remote');
    await pane.navigate('/srv');
    items(pane)[0]?.click();
    key(list(pane), 'ArrowDown');
    expect(document.activeElement).toBe(items(pane)[1]);
    expect(pane.selectedPaths()).toEqual(['/srv/a.txt']);
    key(list(pane), 'ArrowDown', { shiftKey: true });
    expect(pane.selectedPaths()).toEqual(['/srv/a.txt', '/srv/b.txt']);
    expect(items(pane).map((item) => item.getAttribute('aria-selected'))).toEqual([
      'false',
      'true',
      'true',
    ]);
    key(list(pane), ' ');
    expect(pane.selectedPaths()).toEqual(['/srv/a.txt']);
    key(list(pane), 'a', { ctrlKey: true });
    expect(pane.selectedPaths()).toHaveLength(3);
    key(list(pane), 'Home');
    expect(pane.selectedPaths()).toEqual(['/srv/docs']);
  });

  it('opens folders with Enter, goes up with Backspace and opens files', async () => {
    const { pane, log } = makePane('remote');
    await pane.navigate('/srv');
    items(pane)[0]?.click();
    key(list(pane), 'Enter');
    await flush();
    expect(pane.path).toBe('/srv/docs');
    expect(names(pane)).toEqual(['x.md']);
    items(pane)[0]?.click();
    key(list(pane), 'Enter');
    expect(log.opened).toEqual(['/srv/docs/x.md']);
    key(list(pane), 'Backspace');
    await flush();
    expect(pane.path).toBe('/srv');
  });

  it('deletes with the Delete key only when the pane allows it', async () => {
    const remote = makePane('remote');
    await remote.pane.navigate('/srv');
    items(remote.pane)[1]?.click();
    key(list(remote.pane), 'Delete');
    expect(remote.log.deleted).toBe(1);

    document.body.replaceChildren();
    const local = makePane('local', { deleteSelection: undefined });
    await local.pane.navigate('/srv');
    items(local.pane)[1]?.click();
    const event = new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true });
    list(local.pane).dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  it('keeps the old listing and shows the error when a folder cannot be listed', async () => {
    const { pane } = makePane('remote');
    await pane.navigate('/srv');
    expect(await pane.navigate('/nope')).toBe(false);
    expect(pane.path).toBe('/srv');
    expect(pane.element.querySelector('[role=alert]')?.textContent).toBe('No such folder: /nope');
  });

  it('follows a typed path', async () => {
    const { pane } = makePane('remote');
    await pane.navigate('/srv');
    const input = pane.element.querySelector<HTMLInputElement>('input')!;
    input.value = 'docs';
    key(input, 'Enter');
    await flush();
    expect(pane.path).toBe('/srv/docs');
  });

  it('drags the selection to the other pane, which queues it', async () => {
    const local = makePane('local');
    const remote = makePane('remote');
    await local.pane.navigate('/srv');
    await remote.pane.navigate('/');
    items(local.pane)[1]?.click();
    items(local.pane)[2]?.dispatchEvent(new MouseEvent('click', { shiftKey: true, bubbles: true }));
    const data = new FakeDataTransfer();
    drag(items(local.pane)[1]!, 'dragstart', data);
    expect(JSON.parse(data.getData(PANE_DRAG_TYPE))).toEqual({
      side: 'local',
      paths: ['/srv/a.txt', '/srv/b.txt'],
    });
    expect(drag(remote.pane.element, 'dragover', data).defaultPrevented).toBe(true);
    drag(remote.pane.element, 'drop', data);
    expect(remote.log.received).toEqual([['/srv/a.txt', '/srv/b.txt']]);

    // Dropping on the pane it came from does nothing.
    drag(local.pane.element, 'drop', data);
    expect(local.log.received).toEqual([]);
  });

  it('dragging an unselected item drags only that item', async () => {
    const { pane } = makePane('remote');
    await pane.navigate('/srv');
    items(pane)[1]?.click();
    const data = new FakeDataTransfer();
    drag(items(pane)[2]!, 'dragstart', data);
    expect(JSON.parse(data.getData(PANE_DRAG_TYPE)).paths).toEqual(['/srv/b.txt']);
  });

  it('accepts files dropped from outside the app', async () => {
    const { pane, log } = makePane('remote');
    const data = new FakeDataTransfer();
    data.files = [new File(['x'], 'x.txt')];
    drag(pane.element, 'drop', data);
    expect(log.files).toHaveLength(1);
  });

  it('shows a notice instead of the list and focuses its control', () => {
    const { pane } = makePane('local');
    const choose = document.createElement('button');
    pane.showNotice('Choose a folder', choose);
    expect(pane.element.querySelector('[role=status]')?.textContent).toBe('Choose a folder');
    expect(pane.element.querySelector<HTMLElement>('.kd-transfer-table')?.hidden).toBe(true);
    pane.focus();
    expect(document.activeElement).toBe(choose);
  });

  it('shows empty-folder sibling status outside the listbox and renders icons consistently for symlinks', async () => {
    folders.set('/empty', []);
    folders.set('/links', [entry('sym', 'symlink'), entry('dir', 'directory')]);
    const { pane } = makePane('remote');
    await pane.navigate('/empty');
    const statusEl = pane.element.querySelector<HTMLElement>('.kd-sftp-list-status');
    expect(statusEl?.hidden).toBe(false);
    expect(statusEl?.textContent).toBe('folderEmpty');
    expect(list(pane).children).toHaveLength(0);

    await pane.navigate('/links');
    expect(statusEl?.hidden).toBe(true);
    expect(names(pane)).toEqual(['dir/', 'sym']);
    expect(items(pane)[0]?.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(items(pane)[1]?.querySelector('.kd-transfer-col-size')?.textContent).toBe('');
  });

  describe('selectForMenu', () => {
    const selectedNames = (pane: FilePane): string[] =>
      pane.selectedEntries().map((item) => item.name);
    const ctrlClick = (item: HTMLElement | undefined): void => {
      item?.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }));
    };

    it('selects only a row that was not selected', async () => {
      let changes = 0;
      const { pane } = makePane('remote', { selectionChanged: () => (changes += 1) });
      await pane.navigate('/srv');
      items(pane)[1]?.click();
      changes = 0;
      pane.selectForMenu(items(pane)[2]!.querySelector('.kd-transfer-col-name')!);
      expect(selectedNames(pane)).toEqual(['b.txt']);
      expect(items(pane)[2]?.getAttribute('aria-selected')).toBe('true');
      expect(changes).toBe(1);
    });

    it('keeps the selection when the row is already part of it', async () => {
      const { pane } = makePane('remote');
      await pane.navigate('/srv');
      items(pane)[1]?.click();
      ctrlClick(items(pane)[2]);
      pane.selectForMenu(items(pane)[1]!);
      expect(selectedNames(pane)).toEqual(['a.txt', 'b.txt']);
    });

    it('clears the selection for empty space in the list', async () => {
      const { pane } = makePane('remote');
      await pane.navigate('/srv');
      items(pane)[1]?.click();
      pane.selectForMenu(list(pane));
      expect(selectedNames(pane)).toEqual([]);
    });

    it('leaves the selection alone outside the list', async () => {
      const { pane } = makePane('remote');
      await pane.navigate('/srv');
      items(pane)[1]?.click();
      pane.selectForMenu(pane.element.querySelector('input')!);
      expect(selectedNames(pane)).toEqual(['a.txt']);
    });
  });
});
