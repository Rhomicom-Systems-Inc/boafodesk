import type {
  KentedeskApi,
  RemoteEntry,
  RemoteTabInfo,
  SidebarTranslate,
  SidebarView,
  SidebarViewInstance,
  TransferProgress,
  WorkbenchServices,
} from '@kentedesk/contracts';
import { folderTrackingCommand } from './osc7';
import {
  formatSize,
  isValidEntryName,
  joinRemotePath,
  parentRemotePath,
  resolveTypedPath,
  sortEntries,
} from './paths';
import './transfer.css';

export const SFTP_VIEW_ID = 'transfer.sftp';

/** How long a finished transfer stays in the list. */
const FINISHED_TRANSFER_MS = 4000;

/** Kept across views, so the choice survives switching sidebar panels. */
let followPreference = true;

type Attributes = Record<string, string>;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Attributes = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  node.append(...children);
  return node;
}

function kentedesk(): KentedeskApi {
  return (window as unknown as { kentedesk: KentedeskApi }).kentedesk;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

let nextId = 0;

interface InlineForm {
  readonly label: string;
  readonly initial: string;
  submit(name: string): Promise<void>;
}

/**
 * The files of the active SSH tab's server. It lists the folder the remote
 * shell is in (when the shell reports it), and moves files with the SFTP
 * channel of the same connection.
 *
 * List keyboard: up and down move, shift with them extends the selection,
 * space toggles an item, Home and End jump, Enter opens a folder or downloads
 * a file, Backspace goes up, F2 renames, Delete deletes.
 */
export class SftpView implements SidebarViewInstance {
  private readonly root: HTMLElement;
  private readonly emptyState: HTMLElement;
  private readonly main: HTMLElement;
  private readonly trackingNotice: HTMLElement;
  private readonly trackingText: HTMLElement;
  private readonly pathInput: HTMLInputElement;
  private readonly followBox: HTMLInputElement;
  private readonly syncButton: HTMLButtonElement;
  private readonly upButton: HTMLButtonElement;
  private readonly renameButton: HTMLButtonElement;
  private readonly deleteButton: HTMLButtonElement;
  private readonly downloadButton: HTMLButtonElement;
  private readonly inlineHost: HTMLElement;
  private readonly errorLine: HTMLElement;
  private readonly list: HTMLUListElement;
  private readonly transferList: HTMLUListElement;
  private readonly subscriptions: (() => void)[] = [];
  private readonly lastPaths = new Map<string, string>();
  private readonly transfers = new Map<string, TransferProgress>();
  private readonly transferTimers = new Map<string, number>();
  private remote: RemoteTabInfo | null = null;
  private offCwd: (() => void) | null = null;
  private cwdSeen = false;
  private trackingRequested = false;
  private path = '';
  private entries: RemoteEntry[] = [];
  private selected = new Set<string>();
  private anchor = 0;
  private focusIndex = 0;
  private loadId = 0;
  private disposed = false;

  constructor(
    host: HTMLElement,
    private readonly services: WorkbenchServices,
    private readonly t: SidebarTranslate,
    private readonly api: KentedeskApi = kentedesk(),
  ) {
    const id = `kd-sftp-${(nextId += 1)}`;
    this.root = el('div', { class: 'kd-sftp' });
    this.emptyState = el('p', { class: 'kd-sftp-empty', role: 'status' });
    this.main = el('div', { class: 'kd-sftp-main' });

    this.trackingText = el('span', {});
    const enable = this.button(t('enableTracking'), () => this.enableTracking());
    this.trackingNotice = el(
      'div',
      { class: 'kd-sftp-notice', role: 'status' },
      this.trackingText,
      enable,
    );

    this.upButton = this.button(t('up'), () => this.navigate(parentRemotePath(this.path)));
    const refresh = this.button(t('refresh'), () => this.navigate(this.path));
    this.pathInput = el('input', {
      id: `${id}-path`,
      type: 'text',
      class: 'kd-sftp-input',
      'aria-label': t('pathLabel'),
      spellcheck: 'false',
    });
    this.pathInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        this.navigate(resolveTypedPath(this.path, this.pathInput.value));
      } else if (event.key === 'Escape') {
        this.pathInput.value = this.path;
      }
    });
    const pathRow = el('div', { class: 'kd-sftp-row' }, this.upButton, refresh, this.pathInput);

    this.followBox = el('input', { id: `${id}-follow`, type: 'checkbox' });
    this.followBox.checked = followPreference;
    this.followBox.addEventListener('change', () => {
      followPreference = this.followBox.checked;
      if (followPreference) this.syncToTerminal();
    });
    this.syncButton = this.button(t('syncToTerminal'), () => this.syncToTerminal());
    const followRow = el(
      'div',
      { class: 'kd-sftp-row' },
      el(
        'span',
        { class: 'kd-sftp-check' },
        this.followBox,
        el('label', { for: `${id}-follow` }, t('follow')),
      ),
      this.syncButton,
    );

    const newFolder = this.button(t('newFolder'), () => this.askName(this.newFolderForm()));
    this.renameButton = this.button(t('rename'), () => this.renameSelected());
    this.deleteButton = this.button(t('delete'), () => this.run(this.deleteSelected()));
    this.downloadButton = this.button(t('download'), () => this.run(this.downloadSelected()));
    const upload = this.button(t('upload'), () => this.run(this.chooseAndUpload()));
    const actions = el(
      'div',
      { class: 'kd-sftp-row kd-sftp-actions', role: 'toolbar', 'aria-label': t('actions') },
      newFolder,
      this.renameButton,
      this.deleteButton,
      this.downloadButton,
      upload,
    );

    this.inlineHost = el('div', { class: 'kd-sftp-inline' });
    this.errorLine = el('p', { class: 'kd-sftp-error', role: 'alert' });
    this.list = el('ul', {
      class: 'kd-sftp-list',
      role: 'listbox',
      'aria-multiselectable': 'true',
      'aria-label': t('listLabel'),
    });
    this.list.addEventListener('keydown', (event) => this.onKeyDown(event));
    this.transferList = el('ul', { class: 'kd-sftp-transfers', 'aria-label': t('transfersLabel') });

    this.main.append(
      this.trackingNotice,
      pathRow,
      followRow,
      actions,
      this.inlineHost,
      this.errorLine,
      this.list,
      this.transferList,
    );
    this.main.hidden = true;
    this.root.append(this.emptyState, this.main);
    host.append(this.root);

    this.root.addEventListener('dragover', (event) => this.onDragOver(event));
    this.root.addEventListener('dragleave', () => this.root.classList.remove('kd-sftp-dropping'));
    this.root.addEventListener('drop', (event) => this.onDrop(event));

    this.subscriptions.push(
      this.services.onActiveTabChange(() => this.refreshRemote()),
      // A new SSH tab has no remote() until it is connected, so look again on every status change.
      this.api.on('ssh:status', () => this.refreshRemote()),
      this.api.on('sftp:progress', (progress) => this.onProgress(progress)),
    );
    this.refreshRemote();
  }

  focus(): void {
    const target = this.list.querySelector<HTMLElement>('[tabindex="0"]');
    if (target) target.focus();
    else this.pathInput.focus();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const off of this.subscriptions) off();
    this.offCwd?.();
    for (const timer of this.transferTimers.values()) window.clearTimeout(timer);
    this.root.remove();
  }

  private button(label: string, run: () => void): HTMLButtonElement {
    const node = el('button', { type: 'button', class: 'kd-sftp-button' }, label);
    node.addEventListener('click', run);
    return node;
  }

  /** Runs an async action and shows its error. */
  private run(work: Promise<void>): void {
    work.catch((error: unknown) => this.showError(error));
  }

  private showError(error: unknown): void {
    if (!this.disposed) this.errorLine.textContent = errorText(error);
  }

  // ---- Which connection to show ----

  private refreshRemote(): void {
    if (this.disposed) return;
    const tab = this.services.activeTab();
    const next = tab?.instance?.remote?.() ?? null;
    if (next?.connectionId === this.remote?.connectionId && next !== null) return;
    if (next === null && this.remote === null) {
      this.updateEmptyState();
      return;
    }
    this.setRemote(next);
  }

  private updateEmptyState(): void {
    const tab = this.services.activeTab();
    const isRemoteKind = typeof tab?.instance?.remote === 'function';
    this.emptyState.textContent = isRemoteKind ? this.t('emptyConnecting') : this.t('emptyNoSsh');
  }

  private setRemote(next: RemoteTabInfo | null): void {
    this.offCwd?.();
    this.offCwd = null;
    if (this.remote && this.path) this.lastPaths.set(this.remote.connectionId, this.path);
    this.remote = next;
    this.path = '';
    this.entries = [];
    this.selected = new Set();
    this.errorLine.textContent = '';
    this.inlineHost.replaceChildren();
    this.transfers.clear();
    for (const timer of this.transferTimers.values()) window.clearTimeout(timer);
    this.transferTimers.clear();
    this.renderTransfers();
    this.renderList();
    this.emptyState.hidden = next !== null;
    this.main.hidden = next === null;
    if (!next) {
      this.updateEmptyState();
      return;
    }
    this.cwdSeen = next.cwd() !== null;
    this.trackingRequested = false;
    this.updateTracking();
    this.offCwd = next.onCwdChange((cwd) => {
      this.cwdSeen = true;
      this.updateTracking();
      if (followPreference) this.navigate(cwd);
    });
    this.run(this.openInitialFolder(next));
  }

  private async openInitialFolder(remote: RemoteTabInfo): Promise<void> {
    const start =
      remote.cwd() ??
      this.lastPaths.get(remote.connectionId) ??
      (await this.api.invoke('sftp:realpath', { connectionId: remote.connectionId, path: '.' }))
        .path;
    if (this.remote?.connectionId !== remote.connectionId) return;
    await this.load(start);
  }

  private updateTracking(): void {
    this.trackingNotice.hidden = this.cwdSeen;
    this.trackingText.textContent = this.trackingRequested
      ? this.t('trackingRequested')
      : this.t('trackingOff');
    this.syncButton.disabled = (this.remote?.cwd() ?? null) === null;
  }

  private enableTracking(): void {
    if (!this.remote) return;
    this.remote.sendText(folderTrackingCommand());
    this.trackingRequested = true;
    this.updateTracking();
  }

  private syncToTerminal(): void {
    const cwd = this.remote?.cwd();
    if (cwd) this.navigate(cwd);
  }

  // ---- Listing ----

  private navigate(path: string): void {
    this.run(this.load(path));
  }

  private async load(path: string): Promise<void> {
    const remote = this.remote;
    if (!remote) return;
    const id = ++this.loadId;
    try {
      const result = await this.api.invoke('sftp:list', {
        connectionId: remote.connectionId,
        path,
      });
      if (this.disposed || id !== this.loadId || this.remote !== remote) return;
      this.path = result.path;
      this.entries = sortEntries(result.entries);
      this.selected = new Set();
      this.anchor = 0;
      this.focusIndex = 0;
      this.errorLine.textContent = '';
      this.pathInput.value = this.path;
      this.renderList();
    } catch (error) {
      if (this.disposed || id !== this.loadId) return;
      this.pathInput.value = this.path;
      this.showError(error);
    }
  }

  private renderList(): void {
    this.list.replaceChildren(
      ...this.entries.map((entry, index) => this.entryElement(entry, index)),
    );
    this.updateButtons();
    this.upButton.disabled = this.path === '' || this.path === '/';
  }

  private entryElement(entry: RemoteEntry, index: number): HTMLLIElement {
    const isFolder = entry.type === 'directory';
    const kind = this.t(`type.${entry.type}`);
    const modified = entry.mtimeMs > 0 ? new Date(entry.mtimeMs).toLocaleString() : '';
    const item = el(
      'li',
      {
        role: 'option',
        class: 'kd-sftp-item',
        'aria-selected': String(this.selected.has(entry.name)),
        tabindex: index === this.focusIndex ? '0' : '-1',
        'aria-label': isFolder
          ? this.t('itemLabelFolder', { name: entry.name, kind, modified })
          : this.t('itemLabelFile', {
              name: entry.name,
              kind,
              size: formatSize(entry.size),
              modified,
            }),
      },
      el('span', { class: 'kd-sftp-name' }, isFolder ? `${entry.name}/` : entry.name),
      el('span', { class: 'kd-sftp-size' }, isFolder ? '' : formatSize(entry.size)),
    );
    item.addEventListener('click', (event) => {
      this.focusIndex = index;
      if (event.shiftKey) this.selectRange(index);
      else if (event.ctrlKey || event.metaKey) this.toggleAt(index);
      else this.selectOnly(index);
      this.syncListState(true);
    });
    item.addEventListener('dblclick', () => this.open(entry));
    return item;
  }

  private selectOnly(index: number): void {
    const entry = this.entries[index];
    this.selected = entry ? new Set([entry.name]) : new Set();
    this.anchor = index;
  }

  private selectRange(index: number): void {
    const [from, to] = index < this.anchor ? [index, this.anchor] : [this.anchor, index];
    this.selected = new Set(this.entries.slice(from, to + 1).map((entry) => entry.name));
  }

  private toggleAt(index: number): void {
    const entry = this.entries[index];
    if (!entry) return;
    if (this.selected.has(entry.name)) this.selected.delete(entry.name);
    else this.selected.add(entry.name);
    this.anchor = index;
  }

  /** Updates aria-selected and the tab stop without rebuilding the list. */
  private syncListState(focus: boolean): void {
    this.list.querySelectorAll<HTMLElement>('[role=option]').forEach((item, index) => {
      const entry = this.entries[index];
      item.setAttribute(
        'aria-selected',
        String(entry !== undefined && this.selected.has(entry.name)),
      );
      item.tabIndex = index === this.focusIndex ? 0 : -1;
      if (focus && index === this.focusIndex) item.focus();
    });
    this.updateButtons();
  }

  private updateButtons(): void {
    const count = this.selected.size;
    this.renameButton.disabled = count !== 1;
    this.deleteButton.disabled = count === 0;
    this.downloadButton.disabled = count === 0;
  }

  private open(entry: RemoteEntry): void {
    if (entry.type === 'directory' || entry.type === 'symlink') {
      this.navigate(joinRemotePath(this.path, entry.name));
    } else {
      this.selected = new Set([entry.name]);
      this.run(this.downloadSelected());
    }
  }

  private onKeyDown(event: KeyboardEvent): void {
    if (this.entries.length === 0 && event.key !== 'Backspace') return;
    const last = this.entries.length - 1;
    const move = (target: number): void => {
      this.focusIndex = Math.max(0, Math.min(last, target));
      if (event.shiftKey) this.selectRange(this.focusIndex);
      else this.selectOnly(this.focusIndex);
      this.syncListState(true);
    };
    const entry = this.entries[this.focusIndex];
    switch (event.key) {
      case 'ArrowDown':
        move(this.focusIndex + 1);
        break;
      case 'ArrowUp':
        move(this.focusIndex - 1);
        break;
      case 'Home':
        move(0);
        break;
      case 'End':
        move(last);
        break;
      case ' ':
        this.toggleAt(this.focusIndex);
        this.syncListState(false);
        break;
      case 'a':
        if (!(event.ctrlKey || event.metaKey)) return;
        this.selected = new Set(this.entries.map((item) => item.name));
        this.syncListState(false);
        break;
      case 'Enter':
        if (entry) this.open(entry);
        break;
      case 'Backspace':
        if (this.path !== '/' && this.path !== '') this.navigate(parentRemotePath(this.path));
        break;
      case 'F2':
        this.renameSelected();
        break;
      case 'Delete':
        this.run(this.deleteSelected());
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  // ---- Changing files ----

  /** Shows a one-line form for a folder name. */
  private askName(form: InlineForm): void {
    const id = `kd-sftp-name-${(nextId += 1)}`;
    const input = el('input', { id, type: 'text', class: 'kd-sftp-input', spellcheck: 'false' });
    input.value = form.initial;
    const ok = el('button', { type: 'submit', class: 'kd-sftp-button' }, this.t('ok'));
    const cancel = el('button', { type: 'button', class: 'kd-sftp-button' }, this.t('cancel'));
    const error = el('p', { class: 'kd-sftp-error', role: 'alert' });
    const element = el(
      'form',
      { class: 'kd-sftp-row', novalidate: '' },
      el('label', { for: id }, form.label),
      input,
      ok,
      cancel,
    );
    const close = (): void => {
      this.inlineHost.replaceChildren();
      this.focus();
    };
    element.addEventListener('submit', (event) => {
      event.preventDefault();
      const name = input.value.trim();
      if (!isValidEntryName(name)) {
        error.textContent = this.t('invalidName');
        return;
      }
      form.submit(name).then(close, (failure: unknown) => {
        error.textContent = errorText(failure);
      });
    });
    cancel.addEventListener('click', close);
    element.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      close();
    });
    this.inlineHost.replaceChildren(element, error);
    input.focus();
    input.select();
  }

  private newFolderForm(): InlineForm {
    return {
      label: this.t('newFolderLabel'),
      initial: '',
      submit: async (name) => {
        const remote = this.remote;
        if (!remote) return;
        await this.api.invoke('sftp:mkdir', {
          connectionId: remote.connectionId,
          path: joinRemotePath(this.path, name),
        });
        await this.load(this.path);
      },
    };
  }

  private renameSelected(): void {
    const [from] = [...this.selected];
    if (this.selected.size !== 1 || from === undefined) return;
    this.askName({
      label: this.t('renameLabel', { name: from }),
      initial: from,
      submit: async (name) => {
        const remote = this.remote;
        if (!remote || name === from) return;
        await this.api.invoke('sftp:rename', {
          connectionId: remote.connectionId,
          from: joinRemotePath(this.path, from),
          to: joinRemotePath(this.path, name),
        });
        await this.load(this.path);
      },
    });
  }

  private async deleteSelected(): Promise<void> {
    const remote = this.remote;
    const names = [...this.selected];
    if (!remote || names.length === 0) return;
    const { response } = await this.api.invoke('dialog:message', {
      type: 'warning',
      message:
        names.length === 1
          ? this.t('deleteConfirmOne', { name: names[0] ?? '' })
          : this.t('deleteConfirmMany', { count: names.length }),
      detail: this.t('deleteDetail'),
      buttons: [this.t('delete'), this.t('cancel')],
      defaultId: 1,
      cancelId: 1,
    });
    if (response !== 0) return;
    try {
      for (const name of names) {
        await this.api.invoke('sftp:delete', {
          connectionId: remote.connectionId,
          path: joinRemotePath(this.path, name),
        });
      }
    } finally {
      await this.load(this.path);
    }
  }

  // ---- Transfers ----

  private async downloadSelected(): Promise<void> {
    const remote = this.remote;
    if (!remote || this.selected.size === 0) return;
    await this.api.invoke('sftp:download', {
      connectionId: remote.connectionId,
      remotePaths: [...this.selected].map((name) => joinRemotePath(this.path, name)),
    });
  }

  private async chooseAndUpload(): Promise<void> {
    const { paths } = await this.api.invoke('dialog:openFiles', {});
    if (paths.length > 0) await this.upload(paths);
  }

  private async upload(localPaths: string[]): Promise<void> {
    const remote = this.remote;
    if (!remote || this.path === '') return;
    await this.api.invoke('sftp:upload', {
      connectionId: remote.connectionId,
      localPaths,
      remoteDir: this.path,
    });
  }

  private onProgress(progress: TransferProgress): void {
    if (this.disposed || progress.connectionId !== this.remote?.connectionId) return;
    this.transfers.set(progress.transferId, progress);
    const existing = this.transferTimers.get(progress.transferId);
    if (existing !== undefined) window.clearTimeout(existing);
    if (progress.state === 'done' || progress.state === 'cancelled') {
      this.transferTimers.set(
        progress.transferId,
        window.setTimeout(() => this.dismissTransfer(progress.transferId), FINISHED_TRANSFER_MS),
      );
    }
    if (progress.state === 'done' && progress.direction === 'upload') this.navigate(this.path);
    this.renderTransfers();
  }

  private dismissTransfer(transferId: string): void {
    this.transfers.delete(transferId);
    this.transferTimers.delete(transferId);
    this.renderTransfers();
  }

  private renderTransfers(): void {
    this.transferList.replaceChildren(
      ...[...this.transfers.values()].map((transfer) => this.transferElement(transfer)),
    );
  }

  private transferElement(transfer: TransferProgress): HTMLLIElement {
    const verb = this.t(transfer.direction === 'upload' ? 'uploading' : 'downloading');
    const label = this.t('transferLabel', {
      verb,
      file: transfer.file,
      done: transfer.filesDone,
      total: transfer.filesTotal,
    });
    const item = el(
      'li',
      { class: 'kd-sftp-transfer' },
      el('div', { class: 'kd-sftp-transfer-text' }, label),
    );
    if (transfer.state === 'running') {
      const bar = el('progress', {
        max: String(Math.max(1, transfer.bytesTotal)),
        value: String(transfer.bytesDone),
        'aria-label': label,
      });
      const cancel = this.button(this.t('cancelTransfer'), () => {
        this.run(this.api.invoke('sftp:cancel', { transferId: transfer.transferId }));
      });
      item.append(bar, cancel);
    } else if (transfer.state === 'error') {
      item.append(
        el(
          'div',
          { class: 'kd-sftp-error', role: 'alert' },
          this.t('transferFailed', { message: transfer.error ?? '' }),
        ),
        this.button(this.t('dismiss'), () => this.dismissTransfer(transfer.transferId)),
      );
    } else {
      item.append(
        el('div', {}, this.t(transfer.state === 'done' ? 'transferDone' : 'transferCancelled')),
      );
    }
    return item;
  }

  // ---- Dropping files ----

  private onDragOver(event: DragEvent): void {
    if (!this.remote || !event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    this.root.classList.add('kd-sftp-dropping');
  }

  private onDrop(event: DragEvent): void {
    this.root.classList.remove('kd-sftp-dropping');
    if (!this.remote || !event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    const files = [...event.dataTransfer.files];
    if (files.length === 0) return;
    this.run(
      this.api
        .grantDroppedFiles(files)
        .then((paths) => (paths.length > 0 ? this.upload(paths) : undefined)),
    );
  }
}

export const sftpView: SidebarView = {
  id: SFTP_VIEW_ID,
  titleKey: 'transfer:sftp',
  order: 40,
  render: (host, services, t) => new SftpView(host, services, t),
};
