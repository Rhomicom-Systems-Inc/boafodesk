import type {
  CloseRisk,
  ConnectSshWithoutShell,
  ContextMenuItem,
  ContextMenuRequest,
  ContextMenuResult,
  EventPayload,
  BoafodeskApi,
  TabContext,
  TabInstance,
  TabKind,
} from '@boafodesk/contracts';
import { isValidEntryName, joinRemotePath, parentRemotePath, resolveTypedPath } from '../paths';
import { button, el, errorText, boafodesk, uniqueId } from './dom';
import { FilePane, type PaneSource } from './file-pane';
import { showFtpPrompt } from './ftp-prompt';
import { isLocalRoot, joinLocal, parentLocal, resolveTypedLocal } from './local-paths';
import { QueuePanel } from './queue-panel';
import { StartScreen } from './start-screen';
import {
  createTransferTabState,
  restoreTransferTabState,
  transferTabStateSchema,
  type TransferTabState,
  type TransferTarget,
} from './tab-state';
import '@boafodesk/ui/primitives.css';
import '../transfer.css';

export const TRANSFER_KIND_ID = 'transfer';

/** How long to wait after a transfer finishes before listing its folder again. */
const QUEUE_REFRESH_MS = 500;

export interface TransferTabDeps {
  readonly connectSsh: ConnectSshWithoutShell;
  readonly api?: () => BoafodeskApi;
}

export function createTransferTabKind(deps: TransferTabDeps): TabKind<TransferTabState> {
  return {
    id: TRANSFER_KIND_ID,
    titleKey: 'transfer:tabTitle',
    stateSchema: transferTabStateSchema,
    create: createTransferTabState,
    restore: restoreTransferTabState,
    render(host, state, context) {
      return new TransferTab(host, state, context, deps.connectSsh, (deps.api ?? boafodesk)());
    },
  };
}

type Phase = 'start' | 'connecting' | 'connected' | 'lost';

/**
 * A tab with a local and a remote file list and the transfer queue. It
 * connects over SFTP (an SSH connection without a shell) or FTP. The
 * connection lives in main, so the tab can move to another window: the new
 * window attaches to it, and close() is the only place that disconnects.
 */
class TransferTab implements TabInstance<TransferTabState> {
  private readonly root: HTMLElement;
  private readonly t: TabContext['t'];
  private state: TransferTabState;
  private phase: Phase = 'start';
  private disposed = false;
  /** Unsubscribes and frees what belongs to the current screen. */
  private cleanup: (() => void)[] = [];
  private abort: AbortController | null = null;
  private start: StartScreen | null = null;
  private localPane: FilePane | null = null;
  private remotePane: FilePane | null = null;
  private focusTarget: (() => void) | null = null;
  /** The remote pane's place for the new folder and rename forms. */
  private inlineHost: HTMLElement | null = null;
  /** The FTP event watcher, which survives the switch from the connecting screen to the panes. */
  private ftpWatch: (() => void) | null = null;
  /** The right-click menu of the file panes, while they show. */
  private paneMenu: ((target: Element) => ContextMenuItem[] | null) | null = null;

  constructor(
    host: HTMLElement,
    state: TransferTabState,
    private readonly context: TabContext,
    private readonly connectSsh: ConnectSshWithoutShell,
    private readonly api: BoafodeskApi,
  ) {
    this.t = context.t;
    this.state = { ...state };
    this.root = el('div', { class: 'kd-sftp kd-transfer' });
    host.append(this.root);
    if (state.target && state.connectionId !== undefined) void this.attach();
    else if (state.target && state.confirm) this.showConfirm(state.target);
    else if (state.target) this.connect(state.target, state.remoteDir);
    else this.showStart();
  }

  serialize(): TransferTabState {
    return { ...this.state };
  }

  focus(): void {
    this.focusTarget?.();
  }

  /**
   * Text fields get the edit menu. A file pane first selects the row that was
   * right-clicked, then offers its toolbar's actions on the selection.
   */
  contextMenu(request: ContextMenuRequest): ContextMenuResult {
    const target = request.target;
    if (target?.closest('input, textarea')) return 'edit';
    return (target && this.paneMenu?.(target)) ?? null;
  }

  async close(): Promise<void> {
    this.abort?.abort();
    const { target, connectionId } = this.state;
    if (!target || connectionId === undefined || this.phase === 'lost') return;
    const channel = target.protocol === 'ftp' ? 'ftp:disconnect' : 'ssh:disconnect';
    try {
      await this.api.invoke(channel, { connectionId });
    } catch {
      // The connection ended on its own meanwhile, so there is nothing left to close.
    }
  }

  /** Queued and running transfers of this tab's connection end when it closes. */
  async closeRisks(): Promise<readonly CloseRisk[]> {
    const { connectionId } = this.state;
    if (connectionId === undefined || this.phase === 'lost') return [];
    const jobs = await this.api.invoke('transfer:queue:list');
    const count = jobs.filter(
      (job) =>
        job.connectionId === connectionId && (job.state === 'queued' || job.state === 'running'),
    ).length;
    return count === 0
      ? []
      : [{ kind: 'transfer', label: this.t('closeRiskTransfers', { count }) }];
  }

  dispose(): void {
    this.disposed = true;
    // An SFTP connection still being set up shows its prompts in this tab, so it cannot move with it.
    if (this.phase === 'connecting') this.abort?.abort();
    this.clearScreen();
    this.root.remove();
  }

  private update(next: Partial<TransferTabState>): void {
    this.state = { ...this.state, ...next };
    this.context.stateChanged();
  }

  private clearScreen(): void {
    for (const dispose of this.cleanup.splice(0)) dispose();
    this.ftpWatch?.();
    this.ftpWatch = null;
    this.inlineHost = null;
    this.paneMenu = null;
    this.start = null;
    this.localPane = null;
    this.remotePane = null;
    this.focusTarget = null;
    this.root.replaceChildren();
  }

  // ---- Start screen ----

  private showStart(error?: string): void {
    this.clearScreen();
    this.phase = 'start';
    this.context.setTitle(this.t('tabTitle'));
    const { localDir } = this.state;
    this.state = { target: null, ...(localDir !== undefined ? { localDir } : {}) };
    this.context.stateChanged();
    const start = new StartScreen({
      api: this.api,
      t: this.t,
      connect: (target, remoteDir) => this.connect(target, remoteDir),
      importSessions: () => this.context.services.runCommand('vault.importSessions'),
    });
    this.start = start;
    this.cleanup.push(() => start.dispose());
    if (error !== undefined) start.showError(error);
    this.root.append(start.element);
    this.focusTarget = () => start.element.querySelector<HTMLElement>('select, input')?.focus();
    void start.load();
  }

  /** Shown when the connection of a restored or moved tab is gone, or ended while open. */
  private showLost(message: string): void {
    this.clearScreen();
    this.phase = 'lost';
    const target = this.state.target;
    const reconnect = button(
      this.t('reconnect'),
      () => {
        if (target) this.connect(target, this.state.remoteDir);
      },
      'kd-btn-primary',
    );
    const other = button(this.t('otherConnection'), () => this.showStart());
    this.root.append(
      el(
        'div',
        { class: 'kd-transfer-placeholder', role: 'status' },
        el('p', {}, message),
        el('div', { class: 'kd-sftp-row' }, reconnect, other),
      ),
    );
    this.focusTarget = () => reconnect.focus();
  }

  /** For a tab opened from an address: shows the target and sends nothing before Connect. */
  private showConfirm(target: TransferTarget): void {
    this.clearScreen();
    this.phase = 'start';
    const connect = button(
      this.t('confirmConnect'),
      () => this.connect(target, this.state.remoteDir),
      'kd-btn-primary',
    );
    const other = button(this.t('otherConnection'), () => this.showStart());
    const inner = target.target;
    const protocol =
      target.protocol === 'sftp'
        ? 'SFTP'
        : 'security' in inner && inner.security !== 'none'
          ? 'FTPS'
          : 'FTP';
    const port = 'host' in inner && inner.port !== undefined ? `:${inner.port}` : '';
    this.root.append(
      el(
        'div',
        { class: 'kd-transfer-placeholder', role: 'region', 'aria-label': this.t('confirmTitle') },
        el('h2', { class: 'kd-transfer-heading' }, this.t('confirmTitle')),
        el('p', { class: 'kd-transfer-target' }, `${protocol} ${this.targetLabel(target)}${port}`),
        el('p', {}, this.t('confirmBody')),
        el('div', { class: 'kd-sftp-row' }, connect, other),
      ),
    );
    this.focusTarget = () => connect.focus();
  }

  // ---- Connecting ----

  private connectingView(label: string): { status: HTMLElement; promptHost: HTMLElement } {
    this.clearScreen();
    this.phase = 'connecting';
    const status = el('p', { role: 'status', 'aria-live': 'polite' }, this.t('state.connecting'));
    const promptHost = el('div', { class: 'kd-transfer-prompt-host' });
    const cancel = button(this.t('cancel'), () => {
      void this.close().then(() => this.showStart());
    });
    this.root.append(
      el(
        'div',
        { class: 'kd-transfer-connecting' },
        el('h2', { class: 'kd-transfer-heading' }, this.t('connectingTo', { target: label })),
        status,
        promptHost,
        el('div', { class: 'kd-sftp-row' }, cancel),
      ),
    );
    this.focusTarget = () =>
      (promptHost.querySelector<HTMLElement>('input, button') ?? cancel).focus();
    return { status, promptHost };
  }

  private targetLabel(target: TransferTarget): string {
    const inner = target.target;
    if ('host' in inner) return `${inner.username ? `${inner.username}@` : ''}${inner.host}`;
    return this.t('savedTarget');
  }

  private connect(target: TransferTarget, remoteDir?: string): void {
    const { localDir } = this.state;
    // The connection this tab had before, whose unfinished transfers a new SFTP connection may take over.
    const previous =
      target.protocol === 'sftp' && this.state.target?.protocol === 'sftp'
        ? this.state.connectionId
        : undefined;
    this.state = {
      target,
      ...(localDir !== undefined ? { localDir } : {}),
      ...(remoteDir !== undefined ? { remoteDir } : {}),
    };
    this.context.stateChanged();
    if (target.protocol === 'sftp') this.connectSftp(target, previous);
    else void this.connectFtp(target);
  }

  private connectSftp(
    target: Extract<TransferTarget, { protocol: 'sftp' }>,
    previous: string | undefined,
  ): void {
    const { status, promptHost } = this.connectingView(this.targetLabel(target));
    const abort = new AbortController();
    this.abort = abort;
    this.connectSsh({
      api: this.api,
      services: this.context.services,
      target: target.target,
      promptHost,
      signal: abort.signal,
      onStatus: (state, message) => {
        status.textContent = message ?? this.t(`state.${state}`);
      },
    }).then(
      ({ connectionId, title }) => {
        if (this.disposed || abort.signal.aborted) {
          // The tab went away while connecting. Nothing would ever close this connection.
          void this.api.invoke('ssh:disconnect', { connectionId }).catch(() => undefined);
          return;
        }
        this.update({ connectionId });
        this.connected(connectionId, title);
        // Main moves the old connection's queued transfers here only if it is the same server.
        if (previous !== undefined && previous !== connectionId) {
          this.api
            .invoke('transfer:queue:rebind', { from: previous, to: connectionId })
            .catch((error: unknown) => this.remotePane?.showError(error));
        }
      },
      (error: unknown) => {
        if (this.disposed || abort.signal.aborted) return;
        this.showStart(errorText(error));
      },
    );
  }

  private async connectFtp(target: Extract<TransferTarget, { protocol: 'ftp' }>): Promise<void> {
    const view = this.connectingView(this.targetLabel(target));
    let title = '';
    let connectionId: string | null = null;
    // Events can arrive before ftp:connect returns the id. Keep them until then.
    const early: (() => void)[] = [];
    const watch = this.watchFtp(
      () => connectionId,
      view,
      () => title,
      early,
    );
    try {
      const result = await this.api.invoke('ftp:connect', { target: target.target });
      if (this.disposed || this.phase !== 'connecting') {
        // The tab was closed or moved before the id arrived, so no one else can end this connection.
        watch();
        void this.api
          .invoke('ftp:disconnect', { connectionId: result.connectionId })
          .catch(() => undefined);
        return;
      }
      connectionId = result.connectionId;
      title = result.title;
      this.context.setTitle(title);
      this.update({ connectionId });
      for (const replay of early.splice(0)) replay();
    } catch (error) {
      watch();
      if (!this.disposed) this.showStart(errorText(error));
    }
  }

  /**
   * Follows ftp:status and ftp:prompt for one connection. While `id()` is null
   * the events are queued in `early`. Returns the unsubscribe function, which
   * is also called when the screen changes.
   */
  private watchFtp(
    id: () => string | null,
    view: { status: HTMLElement; promptHost: HTMLElement },
    title: () => string,
    early: (() => void)[] = [],
  ): () => void {
    let hidePrompt: (() => void) | null = null;
    const onStatus = (payload: EventPayload<'ftp:status'>): void => {
      if (payload.state === 'ready') {
        if (this.phase === 'connecting') this.connected(payload.connectionId, title());
      } else if (payload.state === 'closed' || payload.state === 'error') {
        const message = payload.message ?? this.t('connectionClosed');
        if (this.phase === 'connected') this.showLost(message);
        else if (this.phase === 'connecting') this.showStart(message);
      } else if (this.phase === 'connecting') {
        view.status.textContent = payload.message ?? this.t(`state.${payload.state}`);
      }
    };
    const onPrompt = (payload: EventPayload<'ftp:prompt'>): void => {
      if (this.phase !== 'connecting') return;
      hidePrompt?.();
      hidePrompt = showFtpPrompt(view.promptHost, payload.prompt, this.t, (answer) => {
        hidePrompt = null;
        this.api
          .invoke('ftp:answer', {
            connectionId: payload.connectionId,
            promptId: payload.promptId,
            answer,
          })
          .catch((error: unknown) => {
            view.status.textContent = errorText(error);
          });
      });
      this.focus();
    };
    const route =
      <P extends { connectionId: string }>(handle: (payload: P) => void) =>
      (payload: P): void => {
        const current = id();
        if (current === null) {
          early.push(() => {
            if (id() === payload.connectionId) handle(payload);
          });
        } else if (payload.connectionId === current) handle(payload);
      };
    const unsubscribe = [
      this.api.on('ftp:status', route(onStatus)),
      this.api.on('ftp:prompt', route(onPrompt)),
    ];
    const stop = (): void => {
      for (const off of unsubscribe.splice(0)) off();
    };
    // The subscription outlives the connecting screen: it also reports a connection that ends.
    this.ftpWatch = stop;
    return stop;
  }

  private async attach(): Promise<void> {
    const { target, connectionId } = this.state;
    if (!target || connectionId === undefined) return;
    try {
      if (target.protocol === 'ftp') {
        const attached = await this.api.invoke('ftp:attach', { connectionId });
        if (this.disposed) return;
        if (!attached) {
          this.showLost(this.t('connectionGone'));
          return;
        }
        this.context.setTitle(attached.title);
        if (attached.state === 'ready') {
          this.phase = 'connecting';
          this.watchFtp(
            () => connectionId,
            { status: el('p', {}), promptHost: el('div', {}) },
            () => attached.title,
          );
          this.connected(connectionId, attached.title);
          return;
        }
        if (attached.state === 'closed' || attached.state === 'error') {
          this.showLost(this.t('connectionGone'));
          return;
        }
        const view = this.connectingView(attached.title);
        this.watchFtp(
          () => connectionId,
          view,
          () => attached.title,
        );
        const pending = attached.pendingPrompt;
        if (pending) {
          showFtpPrompt(view.promptHost, pending.prompt, this.t, (answer) => {
            this.api
              .invoke('ftp:answer', { connectionId, promptId: pending.promptId, answer })
              .catch((error: unknown) => {
                view.status.textContent = errorText(error);
              });
          });
        }
        return;
      }
      const attached = await this.api.invoke('ssh:attach', { connectionId });
      if (this.disposed) return;
      // A connection still asking questions shows them in the window that started it.
      if (!attached || attached.state !== 'ready') {
        this.showLost(this.t('connectionGone'));
        return;
      }
      this.connected(connectionId, this.targetLabel(target));
    } catch (error) {
      if (!this.disposed) this.showLost(errorText(error));
    }
  }

  // ---- Connected: the two panes and the queue ----

  private connected(connectionId: string, title: string): void {
    const keep = this.ftpWatch;
    this.ftpWatch = null;
    this.clearScreen();
    if (keep) this.cleanup.push(keep);
    this.phase = 'connected';
    if (title !== '') this.context.setTitle(title);
    const target = this.state.target;
    if (target?.protocol === 'sftp') {
      this.cleanup.push(
        this.api.on('ssh:status', (payload) => {
          if (payload.connectionId !== connectionId) return;
          if (payload.state === 'closed' || payload.state === 'error') {
            this.showLost(payload.message ?? this.t('connectionClosed'));
          }
        }),
      );
    }

    const { t, api } = this;
    const platform = api.platform;
    const localSource: PaneSource = {
      list: (path) => api.invoke('transfer:local:list', { path }),
      join: (folder, name) => joinLocal(folder, name, platform),
      parent: (path) => parentLocal(path, platform),
      isRoot: (path) => isLocalRoot(path, platform),
      resolveTyped: (current, typed) => resolveTypedLocal(current, typed, platform),
    };
    const remoteSource: PaneSource = {
      list: (path) => api.invoke('transfer:fs:list', { connectionId, path }),
      join: joinRemotePath,
      parent: parentRemotePath,
      isRoot: (path) => path === '/',
      resolveTyped: resolveTypedPath,
    };

    const queue = new QueuePanel(api, t);
    this.cleanup.push(() => queue.dispose());

    const enqueue = (direction: 'upload' | 'download', sources: string[]): void => {
      const local = this.localPane;
      const remote = this.remotePane;
      const targetDir = direction === 'upload' ? remote?.path : local?.path;
      const pane = direction === 'upload' ? remote : local;
      if (!pane) return;
      if (targetDir === null || targetDir === undefined || sources.length === 0) {
        pane.showError(t('noTargetFolder'));
        return;
      }
      api
        .invoke('transfer:queue:add', { connectionId, direction, sources, targetDir })
        .catch((error: unknown) => pane.showError(error));
    };

    // Set once the buttons exist. The panes call it from their constructors already.
    let updateButtons = (): void => undefined;
    const local = new FilePane({
      side: 'local',
      t,
      source: localSource,
      label: t('localFiles'),
      pathLabel: t('localFolder'),
      receive: (paths) => enqueue('download', paths),
      navigated: (path) => this.update({ localDir: path }),
      selectionChanged: () => updateButtons(),
    });
    const remote = new FilePane({
      side: 'remote',
      t,
      source: remoteSource,
      label: t('remoteFiles'),
      pathLabel: t('remoteFolder'),
      openFile: (path) => void this.editRemote(connectionId, path),
      deleteSelection: () => void this.deleteRemote(connectionId),
      renameSelection: () => this.renameRemote(connectionId),
      receive: (paths) => enqueue('upload', paths),
      receiveFiles: (files) => {
        api.grantDroppedFiles(files).then(
          (paths) => enqueue('upload', paths),
          (error: unknown) => remote.showError(error),
        );
      },
      navigated: (path) => this.update({ remoteDir: path }),
      selectionChanged: () => updateButtons(),
    });
    this.localPane = local;
    this.remotePane = remote;
    this.followQueue(connectionId, local, remote);

    const upload = button(t('upload'), () => enqueue('upload', local.selectedPaths()));
    const choose = button(t('chooseFolder'), () => void this.chooseLocal());
    local.toolbar.append(choose, upload);

    const download = button(t('download'), () => enqueue('download', remote.selectedPaths()));
    const newFolder = button(t('newFolder'), () => this.newRemoteFolder(connectionId));
    const rename = button(t('rename'), () => this.renameRemote(connectionId));
    const remove = button(t('delete'), () => void this.deleteRemote(connectionId));
    const edit = button(t('edit'), () => {
      const [path] = remote.selectedPaths();
      if (path !== undefined) void this.editRemote(connectionId, path);
    });
    remote.toolbar.append(download, newFolder, rename, remove, edit);
    const inlineHost = el('div', { class: 'kd-transfer-inline' });
    remote.toolbar.after(inlineHost);
    this.inlineHost = inlineHost;

    updateButtons = (): void => {
      upload.disabled = local.selectedEntries().length === 0 || remote.path === null;
      const selected = remote.selectedEntries();
      download.disabled = selected.length === 0 || local.path === null;
      rename.disabled = selected.length !== 1;
      remove.disabled = selected.length === 0;
      edit.disabled = selected.length !== 1 || selected[0]?.type !== 'file';
    };
    updateButtons();

    // The menu repeats the toolbar buttons, so it acts on the same selection with the same checks.
    const fromButton = (id: string, node: HTMLButtonElement): ContextMenuItem => ({
      id,
      label: node.textContent ?? '',
      enabled: !node.disabled,
      run: () => node.click(),
    });
    const refreshItem = (id: string, pane: FilePane): ContextMenuItem => ({
      id,
      label: t('refresh'),
      run: async () => {
        await pane.refresh();
      },
    });
    this.paneMenu = (target) => {
      if (local.element.contains(target)) {
        local.selectForMenu(target);
        return [
          fromButton('transfer.upload', upload),
          fromButton('transfer.chooseFolder', choose),
          { type: 'separator' },
          refreshItem('transfer.refreshLocal', local),
        ];
      }
      if (remote.element.contains(target)) {
        remote.selectForMenu(target);
        return [
          fromButton('transfer.download', download),
          fromButton('transfer.edit', edit),
          fromButton('transfer.rename', rename),
          fromButton('transfer.delete', remove),
          { type: 'separator' },
          fromButton('transfer.newFolder', newFolder),
          refreshItem('transfer.refreshRemote', remote),
        ];
      }
      return null;
    };

    this.root.append(
      el('div', { class: 'kd-transfer-panes' }, local.element, remote.element),
      queue.element,
    );
    this.focusTarget = () => remote.focus();
    void queue.load();
    void this.openRemoteStart(connectionId, remote);
    void this.openLocalStart(local);
  }

  /**
   * Lists a pane's folder again after transfers into it finish, so new files
   * show without pressing Refresh. Finishes are grouped, so a batch of small
   * files causes one listing, not one per file.
   */
  private followQueue(connectionId: string, local: FilePane, remote: FilePane): void {
    const done = new Set<string>();
    const stale = { local: false, remote: false };
    let timer: ReturnType<typeof setTimeout> | null = null;
    const relist = async (pane: FilePane): Promise<void> => {
      const hadFocus = pane.element.contains(document.activeElement);
      if ((await pane.refresh()) && hadFocus) pane.focus();
    };
    const flush = (): void => {
      timer = null;
      if (this.disposed || this.localPane !== local) return;
      if (stale.local) void relist(local);
      if (stale.remote) void relist(remote);
      stale.local = false;
      stale.remote = false;
    };
    const unsubscribe = this.api.on('transfer:queue', (change) => {
      for (const job of change.jobs) {
        if (job.connectionId !== connectionId || job.state !== 'done' || done.has(job.jobId)) {
          continue;
        }
        done.add(job.jobId);
        if (job.direction === 'upload') stale.remote = true;
        else stale.local = true;
        timer ??= setTimeout(flush, QUEUE_REFRESH_MS);
      }
      for (const jobId of change.removed) done.delete(jobId);
    });
    this.cleanup.push(() => {
      unsubscribe();
      if (timer !== null) clearTimeout(timer);
    });
  }

  private async openRemoteStart(connectionId: string, remote: FilePane): Promise<void> {
    const saved = this.state.remoteDir;
    if (saved !== undefined && (await remote.navigate(saved))) return;
    try {
      const { path } = await this.api.invoke('transfer:fs:realpath', { connectionId, path: '.' });
      await remote.navigate(path);
    } catch (error) {
      remote.showError(error);
    }
  }

  /** The saved folder if it is still allowed, else the first project folder, else ask. */
  private async openLocalStart(local: FilePane): Promise<void> {
    const saved = this.state.localDir;
    if (saved !== undefined && (await local.navigate(saved))) return;
    const [project] = this.context.services.projects.list();
    if (project !== undefined && (await local.navigate(project))) return;
    if (this.localPane !== local) return;
    local.showNotice(
      this.t('chooseLocalNotice'),
      button(this.t('chooseFolder'), () => void this.chooseLocal()),
    );
  }

  private async chooseLocal(): Promise<void> {
    const local = this.localPane;
    if (!local) return;
    try {
      const { path } = await this.api.invoke('transfer:local:pickFolder', {
        ...(local.path !== null ? { defaultPath: local.path } : {}),
      });
      if (path !== null) await local.navigate(path);
    } catch (error) {
      local.showError(error);
    }
  }

  private async editRemote(connectionId: string, remotePath: string): Promise<void> {
    try {
      const { localPath } = await this.api.invoke('transfer:edit:open', {
        connectionId,
        remotePath,
      });
      await this.context.services.openFile(localPath);
    } catch (error) {
      this.remotePane?.showError(error);
    }
  }

  private async deleteRemote(connectionId: string): Promise<void> {
    const remote = this.remotePane;
    if (!remote) return;
    const entries = remote.selectedEntries();
    const paths = remote.selectedPaths();
    if (paths.length === 0) return;
    try {
      const { response } = await this.api.invoke('dialog:message', {
        type: 'warning',
        message:
          entries.length === 1
            ? this.t('deleteConfirmOne', { name: entries[0]?.name ?? '' })
            : this.t('deleteConfirmMany', { count: entries.length }),
        detail: this.t('deleteDetail'),
        buttons: [this.t('delete'), this.t('cancel')],
        defaultId: 1,
        cancelId: 1,
      });
      if (response !== 0) return;
      await this.api.invoke('transfer:fs:delete', { connectionId, paths });
    } catch (error) {
      remote.showError(error);
    }
    await remote.refresh();
  }

  private newRemoteFolder(connectionId: string): void {
    this.askName(this.t('newFolderLabel'), '', async (name) => {
      const remote = this.remotePane;
      if (!remote || remote.path === null) return;
      await this.api.invoke('transfer:fs:mkdir', {
        connectionId,
        path: joinRemotePath(remote.path, name),
      });
      await remote.refresh();
    });
  }

  private renameRemote(connectionId: string): void {
    const remote = this.remotePane;
    const [entry] = remote?.selectedEntries() ?? [];
    if (!remote || entry === undefined || remote.selectedEntries().length !== 1) return;
    this.askName(this.t('renameLabel', { name: entry.name }), entry.name, async (name) => {
      if (remote.path === null || name === entry.name) return;
      await this.api.invoke('transfer:fs:rename', {
        connectionId,
        from: joinRemotePath(remote.path, entry.name),
        to: joinRemotePath(remote.path, name),
      });
      await remote.refresh();
    });
  }

  /** A one-line form under the remote toolbar. */
  private askName(label: string, initial: string, submit: (name: string) => Promise<void>): void {
    const host = this.inlineHost;
    if (!host) return;
    const id = uniqueId('kd-transfer-name');
    const input = el('input', { id, type: 'text', class: 'kd-sftp-input', spellcheck: 'false' });
    input.value = initial;
    const error = el('p', { class: 'kd-sftp-error', role: 'alert' });
    const close = (): void => {
      host.replaceChildren();
      this.remotePane?.focus();
    };
    const form = el(
      'form',
      { class: 'kd-sftp-row', novalidate: '' },
      el('label', { for: id }, label),
      input,
      el('button', { type: 'submit', class: 'kd-btn kd-sftp-button kd-btn-primary' }, this.t('ok')),
      button(this.t('cancel'), close),
    );
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const name = input.value.trim();
      if (!isValidEntryName(name)) {
        error.textContent = this.t('invalidName');
        return;
      }
      submit(name).then(close, (failure: unknown) => {
        error.textContent = errorText(failure);
      });
    });
    form.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      close();
    });
    host.replaceChildren(form, error);
    input.focus();
    input.select();
  }
}
