import type { DockviewApi, IDockviewPanel, SerializedDockview } from 'dockview-react';
import type {
  ActiveTab,
  CloseRisk,
  Command,
  ContextMenuItem,
  ContextMenuRequest,
  ContextMenuResult,
  FileHandler,
  InvokeResponse,
  BoafodeskApi,
  QuickPickOptions,
  SerializedTab,
  SettingDefinition,
  SidebarTranslate,
  SidebarView,
  SidebarViewInstance,
  TabContext,
  TabKind,
  TextLocation,
  WindowSession,
  WorkbenchServices,
} from '@boafodesk/contracts';
import { parseAccelerator, matchesChord, type KeyChord, type KeyEventLike } from './accelerator';
import { collectBufferIds } from './buffer-ids';
import { ProjectsClient, SettingsClient } from './clients';
import { createWorkbenchCommands } from './commands';
import { connectTo } from './connect-to';
import { isEditableTarget, type PopupMenu } from './context-menu';
import { BINARY_KIND_ID, FileTooLargeError } from '@boafodesk/contracts';
import {
  acceptingHandlers,
  baseName,
  chooseFileHandler,
  resolveFileHandler,
} from './file-handlers';
import { createOutlineView } from './outline-view';
import {
  displayTitle,
  normalizeTabName,
  restoreTab,
  serializeTab,
  type TabRecord,
} from './serialize';
import { TABS_PREVIEW_KEY } from './tab-settings';
import {
  buildCloseConfirmation,
  selectCloseRange,
  type CloseConfirmation,
  type CloseRange,
} from './tab-close';
import type { Translate } from './translate';

export type WindowInfo = InvokeResponse<'window:list'>[number];

export interface PanelParams {
  tabId: string;
  kindId?: string;
  dirty?: boolean;
  preview?: boolean;
}

/** A quick pick waiting for the user. */
export interface QuickPickRequest {
  readonly id: number;
  readonly options: QuickPickOptions<unknown>;
  resolve(value: unknown): void;
}

/** What the React parts of the workbench render. Replaced, never mutated. */
export interface WorkbenchState {
  readonly message: string | null;
  readonly statusItems: readonly (readonly [id: string, text: string])[];
  readonly activeTabTitle: string | null;
  /** The sidebar view shown, or null when the sidebar is hidden. */
  readonly sidebarView: string | null;
  readonly sidebarWidth: number;
  readonly distractionFree: boolean;
  readonly quickPick: QuickPickRequest | null;
}

export interface WorkbenchConfig {
  readonly kinds: ReadonlyMap<string, TabKind<unknown>>;
  readonly commands: ReadonlyMap<string, Command>;
  readonly fileHandlers: readonly FileHandler[];
  readonly sidebarViews: ReadonlyMap<string, SidebarView>;
  readonly settings: ReadonlyMap<string, SettingDefinition>;
  readonly translate: Translate;
}

interface OpenTab extends TabRecord {
  readonly host: HTMLDivElement;
  /** Replaced when a crash placeholder is loaded. */
  initialState: unknown;
  error: string | null;
  dirty: boolean;
  /** Last state that serialized cleanly, kept for the session if serialize() starts failing. */
  lastState: unknown;
}

export const SIDEBAR_MIN_WIDTH = 160;
export const SIDEBAR_MAX_WIDTH = 640;
const SIDEBAR_DEFAULT_WIDTH = 260;
/** Debounce for session:update. Main debounces the file write again. */
const SESSION_DELAY_MS = 300;
/** How long a close waits for a tab to say what it would lose. */
const CLOSE_RISK_TIMEOUT_MS = 2000;

function boafodesk(): BoafodeskApi {
  return (window as unknown as { boafodesk: BoafodeskApi }).boafodesk;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function clampSidebarWidth(width: number): number {
  return Math.round(Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, width)));
}

/** Splits "namespace:key" into its parts. A key without a namespace uses `fallback`. */
export function splitKey(key: string, fallback: string): [namespace: string, key: string] {
  const colon = key.indexOf(':');
  return colon > 0 ? [key.slice(0, colon), key.slice(colon + 1)] : [fallback, key];
}

/**
 * Owns one window's workbench outside React: tabs and their DOM hosts, the
 * session sent to main, commands and keybindings, the sidebar, the status
 * bar and the quick pick. React components read `getSnapshot()` and call
 * methods; tab kinds, commands and sidebar views use `services`.
 *
 * Closing and moving a tab differ only in what happens to live sessions.
 * Both remove the panel and call dispose(), which never ends a session. A
 * close also calls the instance's close() when it has one, so a terminal's
 * shell ends; a move leaves the session running for the target window.
 */
export class WorkbenchController {
  readonly services: WorkbenchServices;
  readonly settings: SettingsClient;
  readonly projects: ProjectsClient;
  readonly commands: ReadonlyMap<string, Command>;
  /** Sidebar views by display order, the outline included. */
  readonly sidebarViews: readonly SidebarView[];
  readonly isMac: boolean;
  readonly platform: string;

  private readonly tabs = new Map<string, OpenTab>();
  private readonly moving = new Set<string>();
  private readonly pendingAdopt: SerializedTab[] = [];
  private readonly activeListeners = new Set<(tab: ActiveTab | null) => void>();
  private readonly revealListeners = new Set<(tabId: string) => void>();
  private readonly symbolListeners = new Set<(tabId: string) => void>();
  private readonly stateListeners = new Set<() => void>();
  private readonly chords = new Map<string, KeyChord | null>();
  private api: DockviewApi | null = null;
  private connected = false;
  private restoreStarted = false;
  private restored = false;
  private readonly restoredWaiters: Array<() => void> = [];
  private sessionTimer: ReturnType<typeof setTimeout> | null = null;
  /** Counts requests for a preview tab, so only the latest one opens. */
  private previewRequests = 0;
  /** Counts file opens and changes of the active tab, so a peek that comes late is dropped. */
  private tabChanges = 0;
  /** The active tab when a peek showed it, so it does not take the focus. */
  private peekedTabId: string | null = null;
  /** Tab ids of each group in strip order, as of the last layout change. */
  private tabOrder = new Map<string, string[]>();
  private focusToken = 0;
  private focusFrame: number | null = null;
  private lastDirtyCount = 0;
  private lastSidebarView: string | null = null;
  private sidebarInstance: { viewId: string; instance: SidebarViewInstance } | null = null;
  private focusSidebarOnMount = false;
  private quickPickId = 0;
  private statusItems = new Map<string, string>();
  private state: WorkbenchState = {
    message: null,
    statusItems: [],
    activeTabTitle: null,
    sidebarView: null,
    sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
    distractionFree: false,
    quickPick: null,
  };

  constructor(
    readonly config: WorkbenchConfig,
    private readonly ipc: BoafodeskApi = boafodesk(),
  ) {
    this.platform = ipc.platform;
    this.isMac = ipc.platform === 'darwin';
    this.settings = new SettingsClient(ipc, config.settings);
    this.projects = new ProjectsClient(ipc);
    this.services = this.createServices();
    const outline = createOutlineView((listener) => {
      this.symbolListeners.add(listener);
      return () => this.symbolListeners.delete(listener);
    });
    this.sidebarViews = [...config.sidebarViews.values(), outline].sort(
      (a, b) => a.order - b.order,
    );
    const commands = new Map<string, Command>();
    for (const command of createWorkbenchCommands(this)) commands.set(command.id, command);
    for (const command of config.commands.values()) {
      if (!commands.has(command.id)) commands.set(command.id, command);
    }
    this.commands = commands;
    const [first] = this.sidebarViews;
    this.state = { ...this.state, sidebarView: first?.id ?? null };
  }

  t = (key: string, values?: Record<string, string | number>): string =>
    this.config.translate('workspace', key, values);

  /** Translates "namespace:key". */
  translateKey = (key: string, values?: Record<string, string | number>): string => {
    const [namespace, rest] = splitKey(key, 'workspace');
    return this.config.translate(namespace, rest, values);
  };

  /** The title a kind gives its new tabs. */
  kindTitle(kind: TabKind<unknown>): string {
    const [namespace, key] = splitKey(kind.titleKey, kind.id);
    return this.config.translate(namespace, key);
  }

  // ---- State for React ----

  subscribe = (listener: () => void): (() => void) => {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  };

  getSnapshot = (): WorkbenchState => this.state;

  private setState(patch: Partial<WorkbenchState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of [...this.stateListeners]) listener();
  }

  private syncActiveTabTitle(): void {
    const title = this.activeTab()?.title ?? null;
    if (this.state.activeTabTitle !== title) {
      this.setState({ activeTabTitle: title });
    }
  }

  /** The title the tab's kind set, ignoring a name the user gave the tab. */
  tabKindTitle(tabId: string): string | undefined {
    return this.tabs.get(tabId)?.title;
  }

  /**
   * Gives a tab a name of the user's choosing, kept across restarts and moves
   * between windows. null or a blank name goes back to the kind's title.
   */
  renameTab(tabId: string, name: string | null): void {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    tab.customTitle = name === null ? null : normalizeTabName(name);
    this.keepTabOpen(tabId);
    this.showTitle(tab);
  }

  /** Asks for a new name for a tab in the quick pick. */
  async promptRenameTab(tabId: string): Promise<void> {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    const choice = await this.showQuickPick<{ name: string | null }>({
      placeholder: this.t('renamePlaceholder'),
      initialQuery: displayTitle(tab),
      items: (query) => {
        const name = normalizeTabName(query);
        return [
          ...(name !== null ? [{ label: this.t('renameTo', { name }), value: { name } }] : []),
          ...(tab.customTitle !== null
            ? [{ label: this.t('renameReset'), detail: tab.title, value: { name: null } }]
            : []),
        ];
      },
    });
    if (choice) this.renameTab(tabId, choice.name);
  }

  /** Puts a tab's displayed title on its panel and the window, and saves the session. */
  private showTitle(tab: OpenTab): void {
    this.api?.getPanel(tab.id)?.api.setTitle(displayTitle(tab));
    if (this.api?.activePanel?.id === tab.id) this.syncActiveTabTitle();
    this.scheduleSession();
  }

  /** True when the next file opened from the file tree takes this tab's place. */
  isPreviewTab(tabId: string): boolean {
    return this.tabs.get(tabId)?.preview === true;
  }

  /** Turns a preview tab into an ordinary one, so no other file takes its place. */
  keepTabOpen(tabId: string): void {
    const tab = this.tabs.get(tabId);
    if (!tab?.preview) return;
    tab.preview = false;
    this.syncPanelParams(tab);
    this.scheduleSession();
  }

  private panelParams(tab: OpenTab): PanelParams {
    return { tabId: tab.id, kindId: tab.kindId, dirty: tab.dirty, preview: tab.preview };
  }

  private syncPanelParams(tab: OpenTab): void {
    this.api?.getPanel(tab.id)?.api.updateParameters(this.panelParams(tab));
  }

  private rememberTabOrder(): void {
    this.tabOrder = new Map(
      (this.api?.groups ?? []).map((group) => [group.id, group.panels.map((panel) => panel.id)]),
    );
  }

  /** Whether a tab has another place among its neighbors than before the move. */
  private movedAlongStrip(panel: IDockviewPanel): boolean {
    const before = this.tabOrder.get(panel.group.id) ?? [];
    const now = panel.group.panels.map((other) => other.id);
    // Tabs opened or closed since the last look do not count as a move.
    return (
      before.filter((id) => now.includes(id)).indexOf(panel.id) !==
      now.filter((id) => before.includes(id)).indexOf(panel.id)
    );
  }

  private previewsEnabled(): boolean {
    return this.settings.get(TABS_PREVIEW_KEY);
  }

  /** The group a new tab would open in. */
  private currentGroup() {
    return this.api?.activeGroup ?? this.api?.activePanel?.group;
  }

  /** The preview tab of the group a new tab would open in. */
  private currentPreviewTab(): OpenTab | null {
    for (const panel of this.currentGroup()?.panels ?? []) {
      const tab = this.tabs.get(panel.id);
      if (tab?.preview && !this.moving.has(tab.id)) return tab;
    }
    return null;
  }

  /** Whether closing a tab without asking would lose nothing. */
  private canReplace(tab: OpenTab): boolean {
    if (tab.error !== null || tab.instance?.closeRisks) return false;
    return !(tab.instance?.isDirty?.() ?? tab.dirty);
  }

  tabKindId(tabId: string): string | undefined {
    return this.tabs.get(tabId)?.kindId;
  }

  showStatus = (message: string | null): void => {
    this.setState({ message });
  };

  /** Logs an error and shows it in the status bar. */
  reportError = (error: unknown): void => {
    console.error('[workspace]', error);
    this.showStatus(errorText(error));
  };

  // ---- Wiring ----

  /** Subscribes to main's events and restores the session once. Returns the unsubscribe function. */
  connect(): () => void {
    const offs = [
      this.ipc.on('tab:adopt', ({ tab }) => this.adopt(tab)),
      this.ipc.on('window:flush', () => {
        this.flushSession()
          .then(() => this.ipc.invoke('window:flushed'))
          .catch(this.reportError);
      }),
      this.ipc.on('window:confirmClose', () => {
        this.confirmWindowClose().catch(this.reportError);
      }),
      this.ipc.on('window:mergeInto', ({ targetWindowId }) => {
        this.mergeInto(targetWindowId).catch(this.reportError);
      }),
      this.ipc.on('window:mergeDone', (result) => {
        this.showMergeResult(result);
      }),
      this.ipc.on('window:distractionFree', ({ enabled }) => {
        this.setState({ distractionFree: enabled });
      }),
      this.ipc.on('app:command', ({ commandId }) => {
        this.runCommand(commandId).catch(this.reportError);
      }),
      this.ipc.on('app:openFiles', ({ paths }) => {
        this.openPicked(paths).catch(this.reportError);
      }),
      this.settings.onChange(TABS_PREVIEW_KEY, () => {
        if (this.previewsEnabled()) return;
        for (const tab of [...this.tabs.values()]) this.keepTabOpen(tab.id);
      }),
      this.settings.connect((error) => console.error('[workspace] Settings:', error)),
      this.projects.connect((error) => console.error('[workspace] Projects:', error)),
    ];
    const onPageHide = (): void => void this.flushSession().catch(this.reportError);
    window.addEventListener('pagehide', onPageHide);
    this.connected = true;
    this.maybeRestore();
    return () => {
      this.cancelPendingFocus();
      window.removeEventListener('pagehide', onPageHide);
      for (const off of offs) off();
    };
  }

  setApi(api: DockviewApi): void {
    this.api = api;
    api.onDidRemovePanel((panel) => this.onPanelRemoved(panel.id));
    api.onDidActivePanelChange(({ panel }) => {
      this.tabChanges += 1;
      if (panel?.id !== this.peekedTabId) this.peekedTabId = null;
      if (panel) this.focusWhenVisible(panel.id);
      else this.cancelPendingFocus();
      this.syncActiveTabTitle();
      const active = this.activeTab();
      for (const listener of [...this.activeListeners]) listener(active);
      this.scheduleSession();
    });
    // Dragging a tab to another place keeps it. The event also fires when a
    // whole group moves and when a tab is dropped where it was. A tab alone in
    // its group takes the group along, so that counts as moving the tab.
    api.onDidMovePanel(({ panel, from }) => {
      const alone = panel.group.panels.length === 1;
      if (from !== panel.group || alone || this.movedAlongStrip(panel)) this.keepTabOpen(panel.id);
      this.rememberTabOrder();
    });
    api.onDidLayoutChange(() => {
      this.rememberTabOrder();
      this.scheduleSession();
    });
    this.maybeRestore();
  }

  private maybeRestore(): void {
    if (!this.api || !this.connected || this.restoreStarted) return;
    this.restoreStarted = true;
    this.restore()
      .catch(this.reportError)
      .finally(() => {
        this.restored = true;
        for (const tab of this.pendingAdopt.splice(0)) this.adopt(tab);
        for (const resolve of this.restoredWaiters.splice(0)) resolve();
        // Main holds tabs sent to this window until it is told the listener exists.
        this.ipc.invoke('window:ready').catch(this.reportError);
      });
  }

  private async restore(): Promise<void> {
    const [session, distractionFree, crashed] = await Promise.all([
      this.ipc.invoke('session:get'),
      this.ipc.invoke('window:getDistractionFree').then(
        (result) => result.enabled,
        () => false,
      ),
      this.ipc.invoke('window:getCrashed').then(
        (result) => result.crashed,
        (error: unknown) => {
          console.error('[workspace] Could not ask about a crash:', error);
          return false;
        },
      ),
    ]);
    this.setState({ distractionFree });
    if (!session) return;
    this.restoreSidebar(session);
    const api = this.api;
    if (!api) return;
    for (const tab of session.tabs) {
      if (this.tabs.has(tab.id)) continue;
      if (crashed) {
        // The window stopped working last time: run no kind code until the user asks.
        this.createPlaceholder(tab);
        continue;
      }
      const restored = restoreTab(tab, this.config.kinds);
      const custom = tab.customTitle ?? null;
      if (restored.ok) {
        const record = this.createRecord(tab.id, tab.kind, tab.title, restored.state, null, custom);
        // Until it has loaded, a tab does not know of its own unsaved text.
        record.preview =
          tab.preview === true && this.previewsEnabled() && !(await this.isTabDirty(record));
      } else this.createRecord(tab.id, tab.kind, tab.title, tab.state, restored.error, custom);
    }
    try {
      if (session.layout) api.fromJSON(session.layout as SerializedDockview);
    } catch (error) {
      console.error('[workspace] Could not restore the layout:', error);
      api.clear();
    }
    // The layout and the tab list are saved together, but check both ways.
    for (const panel of [...api.panels]) {
      if (!this.tabs.has(panel.id)) api.removePanel(panel);
    }
    for (const tab of this.tabs.values()) {
      if (!api.getPanel(tab.id)) this.addPanel(tab);
    }
    // Groups can have changed since the save, and each has one preview tab at most.
    for (const group of api.groups) {
      const previews = group.panels.filter((panel) => this.isPreviewTab(panel.id));
      for (const panel of previews.slice(1)) this.keepTabOpen(panel.id);
    }
    // The saved layout holds the parameters from when it was written.
    for (const tab of this.tabs.values()) this.syncPanelParams(tab);
    if (session.activeTabId) api.getPanel(session.activeTabId)?.api.setActive();
    this.syncActiveTabTitle();
  }

  private restoreSidebar(session: WindowSession): void {
    const known = (id: string | null): id is string =>
      id !== null && this.sidebarViews.some((view) => view.id === id);
    this.setState({
      sidebarView: known(session.sidebarView) ? session.sidebarView : null,
      sidebarWidth:
        session.sidebarWidth !== undefined
          ? clampSidebarWidth(session.sidebarWidth)
          : this.state.sidebarWidth,
    });
  }

  // ---- Session ----

  /** Writes the session soon. Several changes in a row make one write. */
  scheduleSession(): void {
    if (!this.restored) return;
    if (this.sessionTimer !== null) return;
    this.sessionTimer = setTimeout(() => {
      this.sessionTimer = null;
      this.sendSession().catch(this.reportError);
    }, SESSION_DELAY_MS);
  }

  /** Writes the session now. */
  async flushSession(): Promise<void> {
    if (this.sessionTimer !== null) clearTimeout(this.sessionTimer);
    this.sessionTimer = null;
    await this.sendSession();
  }

  private async sendSession(): Promise<void> {
    const session = this.snapshot();
    if (session) await this.ipc.invoke('session:update', session);
  }

  /** The window's session as main stores it, or null before the restore finished. */
  snapshot(): WindowSession | null {
    const api = this.api;
    if (!api || !this.restored) return null;
    const tabs: SerializedTab[] = [];
    for (const panel of api.panels) {
      const tab = this.tabs.get(panel.id);
      if (tab && !this.moving.has(tab.id)) tabs.push(this.serializeForSession(tab));
    }
    return {
      layout: api.toJSON(),
      tabs,
      activeTabId: api.activePanel?.id ?? null,
      sidebarView: this.state.sidebarView,
      sidebarWidth: this.state.sidebarWidth,
      dirtyTabs: this.dirtyTabs().length,
    };
  }

  private serializeForSession(tab: OpenTab): SerializedTab {
    try {
      const serialized = serializeTab(tab);
      tab.lastState = serialized.state;
      return serialized;
    } catch (error) {
      console.error(`[workspace] Could not serialize tab ${tab.id}:`, error);
      return { ...serializeTab({ ...tab, instance: null }), state: tab.lastState };
    }
  }

  private dirtyTabs(): OpenTab[] {
    return [...this.tabs.values()].filter(
      (tab) => !this.moving.has(tab.id) && (tab.instance?.isDirty?.() ?? tab.dirty),
    );
  }

  /**
   * Whether a tab has unsaved changes. A tab that never rendered has no
   * instance to ask, so its buffers in main decide. A buffer that cannot be
   * read counts as unsaved, so the user is asked rather than losing text.
   */
  private async isTabDirty(tab: OpenTab): Promise<boolean> {
    if (tab.instance) return tab.instance.isDirty?.() ?? tab.dirty;
    for (const bufferId of collectBufferIds([tab.lastState])) {
      try {
        const entry = await this.ipc.invoke('buffer:get', { bufferId });
        if (entry?.dirty) return true;
      } catch (error) {
        console.error(`[workspace] Could not read buffer ${bufferId}:`, error);
        return true;
      }
    }
    return false;
  }

  /** Every tab with unsaved changes, rendered or not. */
  private async collectDirtyTabs(): Promise<OpenTab[]> {
    const dirty: OpenTab[] = [];
    for (const tab of [...this.tabs.values()]) {
      if (!this.moving.has(tab.id) && (await this.isTabDirty(tab))) dirty.push(tab);
    }
    return dirty;
  }

  // ---- Tabs ----

  async listWindows(): Promise<WindowInfo[]> {
    const all = await this.ipc.invoke('window:list');
    return all.filter((w) => w.windowId !== this.ipc.windowId);
  }

  /** Resolves once restore() finished, whether or not it succeeded. */
  whenRestored(): Promise<void> {
    if (this.restored) return Promise.resolve();
    return new Promise((resolve) => this.restoredWaiters.push(resolve));
  }

  /** Opens a new tab of `kindId` and returns its id. Throws for an unknown kind or bad init. */
  openTab(
    kindId: string,
    init?: unknown,
    title?: string,
    split?: 'right' | 'below',
    first?: boolean,
    background?: boolean,
  ): string {
    const kind = this.config.kinds.get(kindId);
    if (!kind) throw new Error(this.t('unknownKind', { kind: kindId }));
    if (!this.api) throw new Error(this.t('notReady'));
    const state = kind.create(init as Partial<unknown> | undefined);
    const id = crypto.randomUUID();
    const tab = this.createRecord(id, kind.id, title ?? this.kindTitle(kind), state, null);
    this.addPanel(tab, split, first, undefined, background);
    return id;
  }

  /** True when the tab's kind can open a copy of it, such as a local terminal or an SSH tab. */
  canDuplicate(tabId: string): boolean {
    const tab = this.tabs.get(tabId);
    return typeof tab?.instance?.duplicate === 'function' && !this.moving.has(tabId);
  }

  /**
   * Opens a copy of a tab right after it in its group, from the init the tab
   * gives, and returns the new tab's id. The copy keeps a name the user gave
   * the original. Resolves null when the tab cannot be duplicated.
   */
  async duplicateTab(tabId: string): Promise<string | null> {
    const tab = this.tabs.get(tabId);
    const instance = tab?.instance;
    if (!tab || !instance?.duplicate || this.moving.has(tabId)) return null;
    const init = await instance.duplicate();
    const kind = this.config.kinds.get(tab.kindId);
    if (!kind) throw new Error(this.t('unknownKind', { kind: tab.kindId }));
    if (!this.api) throw new Error(this.t('notReady'));
    const state = kind.create(init as Partial<unknown> | undefined);
    const id = crypto.randomUUID();
    const copy = this.createRecord(id, kind.id, this.kindTitle(kind), state, null, tab.customTitle);
    this.addPanel(copy, undefined, false, tabId);
    return id;
  }

  /** Opens a tab from a menu or command, showing errors in the status bar. */
  open(kindId: string): void {
    try {
      this.openTab(kindId);
    } catch (error) {
      this.reportError(error);
    }
  }

  async openFile(
    path: string,
    options?: {
      location?: TextLocation;
      kindId?: string;
      split?: 'right' | 'below';
      preview?: boolean;
      peek?: boolean;
    },
  ) {
    const preview = options?.preview === true && this.previewsEnabled();
    const peek = options?.peek === true;
    if (peek && !preview) return;
    const action = ++this.tabChanges;
    const request = preview ? ++this.previewRequests : null;
    const stat = await this.ipc.invoke('file:stat', { path });
    // The user picked another file to preview while this one was looked up.
    if (request !== null && request !== this.previewRequests) return;
    if (peek && action !== this.tabChanges) return;
    if (!stat || !stat.isFile) throw new Error(this.t('notAFile', { path }));
    const handlers = this.config.fileHandlers;
    const name = baseName(path);
    const resolved = resolveFileHandler(handlers, path, stat.size, options?.kindId);
    if (!resolved) throw new Error(this.t('noHandler', { name }));
    // From M5.16 the binary view takes a file another tab would refuse, and
    // the status bar says why (record 0033, row 10).
    const binary = chooseFileHandler(handlers, path, stat.size, BINARY_KIND_ID);
    let handler = resolved.handler;
    let reason: string | null = null;
    if (resolved.tooLarge) {
      if (!binary) {
        throw new FileTooLargeError(
          path,
          handler.kindId,
          handler.maxBytes ?? 0,
          this.t('fileTooLarge', { name }),
        );
      }
      reason = this.tooLargeReason(name, handler);
      handler = binary;
    } else if (
      binary &&
      options?.kindId === undefined &&
      stat.looksBinary === true &&
      handler.readsText === true
    ) {
      reason = this.t('openedBinaryContent', { name });
      handler = binary;
    } else if (options?.kindId === undefined && handler.kindId === BINARY_KIND_ID) {
      // Every other handler refused the file by size, such as a text file
      // over the code editor's limit.
      const refused = chooseFileHandler(
        handlers.filter((candidate) => candidate.kindId !== BINARY_KIND_ID),
        path,
        0,
      );
      if (refused) reason = this.tooLargeReason(name, refused);
    }
    if (reason !== null && !peek) this.showStatus(reason);
    const existing =
      this.findTabShowing(path, options?.kindId ?? handler.kindId) ??
      (options?.kindId === undefined ? this.findTabShowing(path) : null);
    if (existing) {
      if (peek) {
        this.peekTab(existing.id);
        return;
      }
      if (!preview) this.keepTabOpen(existing.id);
      this.focusTab(existing.id);
      if (options?.location) existing.instance?.reveal?.(options.location);
      return;
    }
    const init = handler.createInit(path, options?.location);
    if (preview) this.openPreviewTab(handler.kindId, init, name, peek);
    else this.openTab(handler.kindId, init, name, options?.split);
  }

  /** Opens a tab in the place of the group's preview tab, as the new preview tab. */
  private openPreviewTab(kindId: string, init: unknown, title: string, peek: boolean): void {
    const kind = this.config.kinds.get(kindId);
    if (!kind) throw new Error(this.t('unknownKind', { kind: kindId }));
    if (!this.api) throw new Error(this.t('notReady'));
    const state = kind.create(init as Partial<unknown> | undefined);
    const previous = this.currentPreviewTab();
    const replace = previous !== null && this.canReplace(previous);
    // Moving through the file tree must not leave a tab behind per file.
    if (peek && previous && !replace) return;
    if (previous && !replace) this.keepTabOpen(previous.id);
    const tab = this.createRecord(crypto.randomUUID(), kind.id, title, state, null);
    tab.preview = true;
    if (peek) this.peekedTabId = tab.id;
    // Open first and close second: a group closes with its last tab.
    this.addPanel(tab, undefined, false, previous?.id);
    if (previous && replace) this.close(previous.id);
  }

  /**
   * Shows an open tab without focusing it. A tab in another group is left
   * alone: the next files would open in that group.
   */
  private peekTab(tabId: string): void {
    const panel = this.api?.getPanel(tabId);
    if (!panel || panel.group !== this.currentGroup()) return;
    if (this.api?.activePanel?.id === tabId) return;
    this.peekedTabId = tabId;
    panel.api.setActive();
  }

  /** Why a file opened in the binary view: the handler that would open it refused it by size. */
  private tooLargeReason(name: string, refused: FileHandler): string {
    const kind = this.config.kinds.get(refused.kindId);
    const bytes = refused.maxBytes ?? 0;
    const megabyte = 1024 * 1024;
    const limit = bytes >= megabyte ? `${Math.round(bytes / megabyte)} MB` : `${bytes} bytes`;
    return this.t('openedBinaryTooLarge', {
      name,
      limit,
      kind: kind ? this.kindTitle(kind) : refused.kindId,
    });
  }

  /** Lets the user pick which tab kind opens a file, from those whose handler accepts it. */
  async openFileWith(path: string): Promise<void> {
    const stat = await this.ipc.invoke('file:stat', { path });
    if (!stat || !stat.isFile) throw new Error(this.t('notAFile', { path }));
    const handlers = acceptingHandlers(this.config.fileHandlers, path, stat.size);
    if (handlers.length === 0) throw new Error(this.t('noHandler', { name: baseName(path) }));
    const items = handlers.flatMap((handler) => {
      const kind = this.config.kinds.get(handler.kindId);
      return kind ? [{ label: this.kindTitle(kind), value: { kindId: handler.kindId } }] : [];
    });
    const choice = await this.showQuickPick<{ kindId: string }>({
      placeholder: this.t('openWithPlaceholder', { name: baseName(path) }),
      items: () => items,
    });
    if (choice) await this.openFile(path, { kindId: choice.kindId });
  }

  /** The file a tab shows, or null for an untitled document or a tab without a file. */
  tabFilePath(tabId: string): string | null {
    const tab = this.tabs.get(tabId);
    if (!tab || tab.error !== null) return null;
    if (tab.instance?.getPath) return tab.instance.getPath();
    let state: unknown;
    try {
      state = tab.instance ? tab.instance.serialize() : tab.initialState;
    } catch (error) {
      console.error('[workspace] Could not read the state of a tab:', error);
      return null;
    }
    for (const handler of this.config.fileHandlers) {
      if (handler.kindId !== tab.kindId) continue;
      const path = handler.pathOf(state);
      if (path !== null) return path;
    }
    return null;
  }

  /** Shows a file in Finder or the file manager. */
  async revealPath(path: string): Promise<void> {
    await this.ipc.invoke('file:reveal', { path });
  }

  /** Puts a path on the clipboard. */
  async copyPath(path: string): Promise<void> {
    await this.ipc.invoke('clipboard:writeText', { text: path });
  }

  private findTabShowing(path: string, kindId?: string): OpenTab | null {
    for (const tab of this.tabs.values()) {
      if (tab.error !== null || this.moving.has(tab.id)) continue;
      // A closed tab keeps its entry until onPanelRemoved tears it down a tick later.
      if (!this.api?.getPanel(tab.id)) continue;
      if (kindId !== undefined && tab.kindId !== kindId) continue;
      const handlers = this.config.fileHandlers.filter((h) => h.kindId === tab.kindId);
      if (handlers.length === 0) continue;
      let state: unknown;
      try {
        state = tab.instance ? tab.instance.serialize() : tab.initialState;
      } catch {
        // A tab that cannot serialize cannot be matched; it still shows its own error.
        continue;
      }
      if (handlers.some((handler) => handler.pathOf(state) === path)) return tab;
    }
    return null;
  }

  activeTab(): ActiveTab | null {
    const id = this.api?.activePanel?.id;
    const tab = id ? this.tabs.get(id) : undefined;
    return tab ? this.toActiveTab(tab) : null;
  }

  listTabs(): ActiveTab[] {
    return (this.api?.panels ?? [])
      .map((panel) => this.tabs.get(panel.id))
      .filter((tab): tab is OpenTab => tab !== undefined && !this.moving.has(tab.id))
      .map((tab) => this.toActiveTab(tab));
  }

  private toActiveTab(tab: OpenTab): ActiveTab {
    return { tabId: tab.id, kindId: tab.kindId, title: displayTitle(tab), instance: tab.instance };
  }

  focusTab(tabId: string): void {
    const panel = this.api?.getPanel(tabId);
    if (!panel) return;
    this.tabChanges += 1;
    this.peekedTabId = null;
    panel.api.setActive();
    for (const listener of [...this.revealListeners]) listener(tabId);
    this.focusWhenVisible(tabId);
  }

  /** Calls back when a tab is asked for by id, also when it is already the active one. */
  onRevealTab(listener: (tabId: string) => void): () => void {
    this.revealListeners.add(listener);
    return () => this.revealListeners.delete(listener);
  }

  /** Focuses an already-active tab when its tab header is clicked. */
  focusActiveTab(tabId: string): void {
    if (this.api?.activePanel?.id !== tabId) return;
    this.tabChanges += 1;
    this.peekedTabId = null;
    this.focusWhenVisible(tabId);
  }

  private cancelPendingFocus(): void {
    this.focusToken += 1;
    if (this.focusFrame !== null) {
      window.cancelAnimationFrame?.(this.focusFrame);
      this.focusFrame = null;
    }
  }

  private focusWhenVisible(tabId: string): void {
    const token = ++this.focusToken;
    if (this.focusFrame !== null) {
      window.cancelAnimationFrame?.(this.focusFrame);
      this.focusFrame = null;
    }
    if (tabId === this.peekedTabId) return;
    const attempt = (remainingFrames: number): void => {
      if (token !== this.focusToken) return;
      if (this.api?.activePanel?.id !== tabId) return;
      const tab = this.tabs.get(tabId);
      if (!tab) return;
      if (
        typeof document !== 'undefined' &&
        document.querySelector('[aria-modal="true"], .kd-quickpick, .kd-menu') !== null
      ) {
        return;
      }
      const visibility =
        typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
          ? window.getComputedStyle(tab.host).visibility
          : '';
      if (visibility === 'hidden') {
        if (remainingFrames > 0 && typeof window.requestAnimationFrame === 'function') {
          this.focusFrame = window.requestAnimationFrame(() => {
            this.focusFrame = null;
            attempt(remainingFrames - 1);
          });
        }
        return;
      }
      const active = typeof document !== 'undefined' ? document.activeElement : null;
      if (active !== null && tab.host.contains(active)) return;
      tab.instance?.focus?.();
    };
    attempt(4);
  }

  /** Mounts a tab's host into its panel. Renders the tab the first time. */
  attach(tabId: string, container: HTMLElement): () => void {
    const tab = this.tabs.get(tabId);
    if (!tab) return () => undefined;
    container.append(tab.host);
    if (!tab.instance && tab.error === null) {
      this.renderTab(tab);
    }
    if (this.api?.activePanel?.id === tabId) this.focusWhenVisible(tabId);
    return () => {
      if (tab.host.parentElement === container) container.removeChild(tab.host);
    };
  }

  /** Closes a tab without asking. */
  close(tabId: string): void {
    this.api?.getPanel(tabId)?.api.close();
  }

  /**
   * Closes a tab, first asking when it has unsaved changes or would end
   * something still running, such as a program or an SSH session.
   */
  async requestClose(tabId: string): Promise<void> {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    const [dirty, risks] = await Promise.all([this.isTabDirty(tab), this.closeRisksOf(tab)]);
    if (dirty) {
      const canSave = typeof tab.instance?.save === 'function';
      const buttons = canSave
        ? [this.t('save'), this.t('dontSave'), this.t('cancel')]
        : [this.t('dontSave'), this.t('cancel')];
      const { response } = await this.ipc.invoke('dialog:message', {
        type: 'warning',
        message: this.t('closeDirtyMessage', { title: displayTitle(tab) }),
        detail: [this.t('closeDirtyDetail'), ...risks.map((risk) => risk.label)].join('\n'),
        buttons,
        defaultId: 0,
        cancelId: buttons.length - 1,
      });
      if (response === buttons.length - 1) return;
      if (canSave && response === 0 && !(await tab.instance?.save?.())) return;
    } else if (risks.length > 0) {
      const confirmation = buildCloseConfirmation(
        [{ title: displayTitle(tab), dirty: false, risks }],
        this.t,
      );
      if (confirmation && (await this.confirm(confirmation)) === confirmation.cancelId) return;
    }
    this.close(tabId);
  }

  /**
   * Closes the tabs a tab menu entry covers: the tab, the others in its
   * group, those to its left or right in its group, or the whole group.
   */
  async requestCloseRange(tabId: string, range: CloseRange): Promise<void> {
    if (range === 'one') {
      await this.requestClose(tabId);
      return;
    }
    await this.closeTabs(selectCloseRange(this.groupTabIds(tabId), tabId, range));
  }

  /** How many tabs sit left and right of a tab in its group, for the tab menu. */
  tabNeighbors(tabId: string): { left: number; right: number } {
    const ids = this.groupTabIds(tabId);
    const index = ids.indexOf(tabId);
    if (index < 0) return { left: 0, right: 0 };
    return { left: index, right: ids.length - index - 1 };
  }

  /** The open tabs of a tab's group, in strip order. */
  private groupTabIds(tabId: string): string[] {
    const group = this.api?.getPanel(tabId)?.group;
    if (!group) return [];
    return group.panels
      .map((panel) => panel.id)
      .filter((id) => this.tabs.has(id) && !this.moving.has(id));
  }

  /**
   * Closes several tabs after one confirmation that lists everything they
   * would lose: unsaved changes, running programs, SSH sessions and
   * transfers. Resolves false when the user cancelled or a save failed.
   */
  async closeTabs(tabIds: readonly string[]): Promise<boolean> {
    const tabs = tabIds
      .map((id) => this.tabs.get(id))
      .filter((tab): tab is OpenTab => tab !== undefined && !this.moving.has(tab.id));
    if (tabs.length === 0) return true;
    const losses = await Promise.all(
      tabs.map(async (tab) => {
        const [dirty, risks] = await Promise.all([this.isTabDirty(tab), this.closeRisksOf(tab)]);
        return { tab, title: displayTitle(tab), dirty, risks };
      }),
    );
    const confirmation = buildCloseConfirmation(losses, this.t);
    if (confirmation) {
      const response = await this.confirm(confirmation);
      if (response === confirmation.cancelId) return false;
      if (response === confirmation.saveId) {
        const dirty = losses.filter((loss) => loss.dirty).map((loss) => loss.tab);
        // Save all must not drop a tab it cannot save: stop and show it instead.
        const unsavable = dirty.find((tab) => typeof tab.instance?.save !== 'function');
        if (unsavable) {
          this.focusTab(unsavable.id);
          this.showStatus(this.t('cannotSaveAllTabs', { title: displayTitle(unsavable) }));
          return false;
        }
        for (const tab of dirty) {
          this.focusTab(tab.id);
          if (!(await tab.instance?.save?.())) return false;
        }
      }
    }
    for (const tab of tabs) this.close(tab.id);
    return true;
  }

  /** Shows a close confirmation and resolves with the index of the chosen button. */
  private async confirm(confirmation: CloseConfirmation): Promise<number> {
    const { response } = await this.ipc.invoke('dialog:message', {
      type: 'warning',
      message: confirmation.message,
      detail: confirmation.detail,
      buttons: confirmation.buttons,
      defaultId: 0,
      cancelId: confirmation.cancelId,
    });
    return response;
  }

  /**
   * What closing a tab would end besides unsaved changes. A tab that does
   * not answer in time, or fails, is taken to risk nothing, so a broken tab
   * cannot block closing.
   */
  private async closeRisksOf(tab: OpenTab): Promise<readonly CloseRisk[]> {
    const instance = tab.instance;
    if (!instance?.closeRisks) return [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = new Promise<readonly CloseRisk[]>((resolve) => {
        timer = setTimeout(() => resolve([]), CLOSE_RISK_TIMEOUT_MS);
      });
      return await Promise.race([Promise.resolve(instance.closeRisks()), timeout]);
    } catch (error) {
      console.error(`[workspace] closeRisks() of tab ${tab.id} failed:`, error);
      return [];
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Answers main's window:confirmClose, and closes the window for
   * CmdOrCtrl+W without tabs: asks about unsaved tabs, then closes.
   */
  async confirmWindowClose(): Promise<void> {
    const dirty = await this.collectDirtyTabs();
    if (dirty.length > 0) {
      const buttons = [this.t('saveAll'), this.t('dontSave'), this.t('cancel')];
      const { response } = await this.ipc.invoke('dialog:message', {
        type: 'warning',
        message: this.t('closeWindowMessage', { count: dirty.length }),
        detail: this.t('closeWindowDetail'),
        buttons,
        defaultId: 0,
        cancelId: 2,
      });
      if (response === 2) return;
      if (response === 0) {
        // Save All must not drop a tab it cannot save: stop and show it instead.
        const unsavable = dirty.find((tab) => typeof tab.instance?.save !== 'function');
        if (unsavable) {
          this.focusTab(unsavable.id);
          this.showStatus(this.t('cannotSaveAll', { title: displayTitle(unsavable) }));
          return;
        }
        for (const tab of dirty) {
          this.focusTab(tab.id);
          if (!(await tab.instance?.save?.())) return;
        }
      }
    }
    // The user chose to close: free what main holds for each tab, then close.
    for (const tab of [...this.tabs.values()]) {
      try {
        await tab.instance?.close?.();
      } catch (error) {
        console.error(`[workspace] Closing tab ${tab.id} failed:`, error);
      }
    }
    await this.flushSession();
    await this.ipc.invoke('window:close');
  }

  /** Sends a tab to another window, or a new one. The tab stays here if main refuses. */
  async move(tabId: string, target: number | 'new'): Promise<boolean> {
    const tab = this.tabs.get(tabId);
    const api = this.api;
    if (!tab || !api) return false;
    // Sending a tab to another window is a choice to keep it.
    this.keepTabOpen(tabId);
    let serialized: SerializedTab;
    try {
      serialized = serializeTab(tab);
    } catch (error) {
      this.showStatus(this.t('moveFailed', { message: errorText(error) }));
      return false;
    }
    try {
      await this.ipc.invoke('tab:transfer', {
        tab: serialized,
        ...(target === 'new' ? {} : { targetWindowId: target }),
      });
    } catch (error) {
      this.showStatus(this.t('moveFailed', { message: errorText(error) }));
      return false;
    }
    this.showStatus(null);
    const panel = api.getPanel(tabId);
    this.moving.add(tabId);
    if (panel) api.removePanel(panel);
    // A window whose last tab moved away has nothing left to show.
    if (api.panels.length === 0) {
      await this.flushSession();
      await this.ipc.invoke('window:close');
    }
    return true;
  }

  /**
   * Answers window:mergeInto: sends every tab, in strip order group by
   * group, to the target window, then closes this window. Live sessions
   * reattach there by id. The split layout is not kept. Stops at the first
   * tab main refuses, so nothing is lost and the window stays open.
   */
  async mergeInto(targetWindowId: number): Promise<void> {
    await this.whenRestored();
    const api = this.api;
    if (!api) return;
    const ids = api.groups.flatMap((group) => group.panels.map((panel) => panel.id));
    for (const id of ids) {
      if (!this.tabs.has(id) || this.moving.has(id)) continue;
      // move() closes the window once its last tab is gone.
      if (!(await this.move(id, targetWindowId))) return;
    }
    if (ids.length === 0) {
      await this.flushSession();
      await this.ipc.invoke('window:close');
    }
  }

  /** Moves the tabs of every other window into this one and closes those windows. */
  async mergeWindows(): Promise<void> {
    this.showMergeResult(await this.ipc.invoke('window:mergeAll'));
  }

  /** Says how a merge into this window went. */
  private showMergeResult({ windows, failed }: { windows: number; failed: number }): void {
    this.showStatus(
      failed > 0
        ? this.t('mergeFailed', { count: failed })
        : this.t('mergeDone', { count: windows }),
    );
  }

  /** Recreates a tab sent from another window. */
  adopt(tab: SerializedTab): void {
    if (!this.api || !this.restored) {
      this.pendingAdopt.push(tab);
      return;
    }
    const id = this.tabs.has(tab.id) ? crypto.randomUUID() : tab.id;
    const restored = restoreTab(tab, this.config.kinds);
    const custom = tab.customTitle ?? null;
    const record = restored.ok
      ? this.createRecord(id, tab.kind, tab.title, restored.state, null, custom)
      : this.createRecord(id, tab.kind, tab.title, tab.state, restored.error, custom);
    this.addPanel(record);
  }

  /** Asks for files and opens each one. */
  async openFromDialog(): Promise<void> {
    const { paths } = await this.ipc.invoke('dialog:openFiles', {});
    await this.openPicked(paths);
  }

  /** Opens files dropped on the window. Paths come from the preload, which grants access to them. */
  async openDropped(files: readonly File[]): Promise<void> {
    const paths = await this.ipc.grantDroppedFiles(files);
    await this.openPicked(paths);
  }

  /**
   * Opens files the user picked (dialog, drop, the OS or Open recent) and
   * puts each one that opened on the recently opened list. A file that
   * cannot open is reported and the rest still open.
   */
  async openPicked(paths: readonly string[]): Promise<void> {
    for (const path of paths) {
      try {
        await this.openFile(path);
      } catch (error) {
        this.reportError(error);
        continue;
      }
      this.ipc.invoke('recent:opened', { path }).catch((error: unknown) => {
        console.error('[workspace] Could not update the recently opened list:', error);
      });
    }
  }

  /** Lists the recently opened files in the quick pick and opens the one chosen. */
  async pickRecent(): Promise<void> {
    const files = await this.ipc.invoke('recent:list');
    if (files.length === 0) {
      this.showStatus(this.t('noRecentFiles'));
      return;
    }
    const choice = await this.showQuickPick<{ id: string }>({
      placeholder: this.t('openRecentPlaceholder'),
      items: (query) => {
        const needle = query.trim().toLowerCase();
        return files
          .filter((file) => needle === '' || file.path.toLowerCase().includes(needle))
          .map((file) => ({ label: file.name, detail: file.path, value: { id: file.id } }));
      },
    });
    if (!choice) return;
    const { path } = await this.ipc.invoke('recent:open', { id: choice.id });
    if (path === null) this.showStatus(this.t('recentFileGone'));
    else await this.openPicked([path]);
  }

  /** Asks for an address and opens it. See connectTo. */
  connectTo(services: WorkbenchServices): Promise<void> {
    return connectTo(services, this.ipc);
  }

  /**
   * Saves every tab with unsaved changes. An untitled tab is shown first and
   * asks for a path. Cancel there, or a tab that fails to save, skips that
   * tab and the rest are still saved.
   */
  async saveAll(): Promise<void> {
    for (const tab of await this.collectDirtyTabs()) {
      if (!tab.instance || (tab.instance.getPath?.() ?? null) === null) this.focusTab(tab.id);
      const instance = tab.instance;
      if (typeof instance?.save !== 'function') {
        this.showStatus(this.t('cannotSaveAllTabs', { title: displayTitle(tab) }));
        continue;
      }
      try {
        await instance.save();
      } catch (error) {
        this.reportError(error);
      }
    }
  }

  /** A tab from a window that crashed: shown but not run until the user loads it. */
  private createPlaceholder(serialized: SerializedTab): void {
    const tab = this.createRecord(
      serialized.id,
      serialized.kind,
      serialized.title,
      serialized.state,
      this.t('crashedPlaceholder'),
      serialized.customTitle ?? null,
    );
    const doc = tab.host.ownerDocument;
    const message = doc.createElement('p');
    message.textContent = this.t('crashedPlaceholder');
    const load = doc.createElement('button');
    load.type = 'button';
    load.textContent = this.t('loadTab');
    load.addEventListener('click', () => {
      const restored = restoreTab(serialized, this.config.kinds);
      tab.host.replaceChildren();
      if (!restored.ok) {
        tab.error = restored.error;
        tab.host.textContent = this.t('renderFailed', { message: restored.error });
        return;
      }
      tab.error = null;
      tab.initialState = restored.state;
      tab.lastState = restored.state;
      this.renderTab(tab);
      tab.instance?.focus?.();
    });
    const placeholder = doc.createElement('div');
    placeholder.className = 'kd-placeholder';
    placeholder.append(message, load);
    tab.host.replaceChildren(placeholder);
  }

  private createRecord(
    id: string,
    kindId: string,
    title: string,
    state: unknown,
    error: string | null,
    customTitle: string | null = null,
  ): OpenTab {
    const host = document.createElement('div');
    host.className = 'kd-tab-host';
    host.dataset['tabId'] = id;
    host.dataset['tabKind'] = kindId;
    const tab: OpenTab = {
      id,
      kindId,
      title,
      customTitle,
      preview: false,
      initialState: state,
      instance: null,
      host,
      error,
      dirty: false,
      lastState: state,
    };
    if (error !== null) host.textContent = this.t('renderFailed', { message: error });
    this.tabs.set(id, tab);
    return tab;
  }

  private addPanel(
    tab: OpenTab,
    split?: 'right' | 'below',
    first?: boolean,
    after?: string,
    background?: boolean,
  ): IDockviewPanel | undefined {
    const reference = split ? this.api?.activePanel : undefined;
    const firstGroup = first && !split ? this.api?.groups[0] : undefined;
    const afterPanel = after && !split && !first ? this.api?.getPanel(after) : undefined;
    const afterGroup = afterPanel?.group;
    const added = this.api?.addPanel<PanelParams>({
      id: tab.id,
      component: 'tab',
      title: displayTitle(tab),
      params: this.panelParams(tab),
      ...(background ? { inactive: true } : {}),
      ...(reference ? { position: { referencePanel: reference, direction: split } } : {}),
      ...(firstGroup
        ? { position: { referenceGroup: firstGroup, direction: 'within' as const, index: 0 } }
        : {}),
      ...(afterPanel && afterGroup
        ? {
            position: {
              referenceGroup: afterGroup,
              direction: 'within' as const,
              index: afterGroup.panels.indexOf(afterPanel) + 1,
            },
          }
        : {}),
    });
    this.syncActiveTabTitle();
    return added;
  }

  private renderTab(tab: OpenTab): void {
    const kind = this.config.kinds.get(tab.kindId);
    if (!kind) {
      tab.error = this.t('unknownKind', { kind: tab.kindId });
      tab.host.textContent = this.t('renderFailed', { message: tab.error });
      return;
    }
    const context: TabContext = {
      tabId: tab.id,
      setTitle: (title) => {
        tab.title = title;
        this.showTitle(tab);
      },
      setDirty: (dirty) => {
        tab.dirty = dirty;
        if (dirty) tab.preview = false;
        this.syncPanelParams(tab);
        // Main reads the dirty count when a window closes, so it must not lag.
        const count = this.dirtyTabs().length;
        if (count !== this.lastDirtyCount) {
          this.lastDirtyCount = count;
          if (this.restored) this.flushSession().catch(this.reportError);
        } else {
          this.scheduleSession();
        }
      },
      symbolsChanged: () => {
        for (const listener of [...this.symbolListeners]) listener(tab.id);
      },
      stateChanged: () => this.scheduleSession(),
      services: this.services,
      t: (key, values) => {
        const [namespace, rest] = splitKey(key, kind.id);
        return this.config.translate(namespace, rest, values);
      },
    };
    try {
      tab.instance = kind.render(tab.host, tab.initialState, context);
    } catch (error) {
      tab.error = errorText(error);
      tab.host.textContent = this.t('renderFailed', { message: tab.error });
    }
    if (this.api?.activePanel?.id === tab.id) {
      const active = this.activeTab();
      for (const listener of [...this.activeListeners]) listener(active);
    }
  }

  private onPanelRemoved(tabId: string): void {
    // Dragging a tab to another group can remove and re-add its panel. Wait a
    // tick and only tear the tab down if its panel is really gone.
    setTimeout(() => {
      if (this.api?.getPanel(tabId)) return;
      const tab = this.tabs.get(tabId);
      if (!tab) return;
      this.tabs.delete(tabId);
      const moved = this.moving.delete(tabId);
      const instance = tab.instance;
      tab.instance = null;
      tab.host.remove();
      this.syncActiveTabTitle();
      this.scheduleSession();
      if (!instance) return;
      try {
        if (!moved) Promise.resolve(instance.close?.()).catch(this.reportError);
        instance.dispose();
      } catch (error) {
        this.reportError(error);
      }
    }, 0);
  }

  // ---- Groups ----

  /** Puts the active tab in a new group beside its own, or adds an empty group there. */
  split(direction: 'right' | 'below'): void {
    const api = this.api;
    const group = api?.activeGroup;
    if (!api || !group) return;
    const panel = group.activePanel;
    if (panel && group.panels.length > 1) {
      panel.api.moveTo({ group, position: direction === 'right' ? 'right' : 'bottom' });
      this.focusTab(panel.id);
      return;
    }
    const added = api.addGroup({ referenceGroup: group, direction });
    added.api.setActive();
  }

  focusGroup(delta: 1 | -1): void {
    const api = this.api;
    if (!api || api.groups.length < 2) return;
    const groups = api.groups;
    const index = api.activeGroup ? groups.indexOf(api.activeGroup) : -1;
    const next = groups[(index + delta + groups.length) % groups.length];
    if (!next) return;
    const panel = next.activePanel;
    if (panel) this.focusTab(panel.id);
    else next.api.setActive();
  }

  // ---- Commands and keybindings ----

  isEnabled(command: Command): boolean {
    try {
      return command.enabled?.(this.services) ?? true;
    } catch (error) {
      console.error(`[workspace] enabled() of ${command.id} failed:`, error);
      return false;
    }
  }

  async runCommand(id: string): Promise<void> {
    const command = this.commands.get(id);
    if (!command) throw new Error(this.t('unknownCommand', { id }));
    if (!this.isEnabled(command)) return;
    await command.run(this.services);
  }

  /**
   * Runs the command bound to a key press. Called for keydown on the window,
   * after the focused element had its turn: a tab that handles a key itself
   * calls preventDefault, and then the key is left alone.
   */
  handleKeyDown(event: KeyEventLike & { defaultPrevented: boolean; preventDefault(): void }) {
    if (event.defaultPrevented || this.state.quickPick) return;
    for (const command of this.commands.values()) {
      if (!command.keybinding) continue;
      const chord = this.chordOf(command.keybinding);
      if (!chord || !matchesChord(event, chord) || !this.isEnabled(command)) continue;
      event.preventDefault();
      this.runCommand(command.id).catch(this.reportError);
      return;
    }
  }

  private chordOf(keybinding: string): KeyChord | null {
    if (!this.chords.has(keybinding)) {
      this.chords.set(keybinding, parseAccelerator(keybinding, this.isMac));
    }
    return this.chords.get(keybinding) ?? null;
  }

  // ---- Sidebar ----

  showSidebarView(viewId: string): void {
    if (!this.sidebarViews.some((view) => view.id === viewId)) {
      this.showStatus(this.t('unknownView', { id: viewId }));
      return;
    }
    if (this.sidebarInstance?.viewId === viewId) {
      this.sidebarInstance.instance.focus?.();
    } else {
      this.focusSidebarOnMount = true;
    }
    if (this.state.distractionFree) this.setDistractionFree(false);
    if (this.state.sidebarView !== viewId) {
      this.setState({ sidebarView: viewId });
      this.scheduleSession();
    }
  }

  toggleSidebar(): void {
    if (this.state.sidebarView !== null) {
      this.lastSidebarView = this.state.sidebarView;
      this.setState({ sidebarView: null });
      this.scheduleSession();
      const panel = this.api?.activePanel;
      if (panel) this.focusTab(panel.id);
      return;
    }
    const viewId = this.lastSidebarView ?? this.sidebarViews[0]?.id;
    if (viewId) this.showSidebarView(viewId);
  }

  setSidebarWidth(width: number): void {
    const clamped = clampSidebarWidth(width);
    if (clamped === this.state.sidebarWidth) return;
    this.setState({ sidebarWidth: clamped });
    this.scheduleSession();
  }

  /** Translator for a sidebar view's own strings, in the namespace of its titleKey. */
  sidebarTranslate(view: SidebarView): SidebarTranslate {
    const [namespace] = splitKey(view.titleKey, view.id.split('.')[0] ?? view.id);
    return (key, values) => this.config.translate(namespace, key, values);
  }

  /** Renders a sidebar view into `host`. Returns the cleanup function. */
  mountSidebarView(viewId: string, host: HTMLElement): () => void {
    const view = this.sidebarViews.find((candidate) => candidate.id === viewId);
    if (!view) return () => undefined;
    let instance: SidebarViewInstance;
    try {
      instance = view.render(host, this.services, this.sidebarTranslate(view));
    } catch (error) {
      host.textContent = this.t('renderFailed', { message: errorText(error) });
      return () => host.replaceChildren();
    }
    const mounted = { viewId, instance };
    this.sidebarInstance = mounted;
    if (this.focusSidebarOnMount) {
      this.focusSidebarOnMount = false;
      instance.focus?.();
    }
    return () => {
      if (this.sidebarInstance === mounted) this.sidebarInstance = null;
      try {
        instance.dispose();
      } catch (error) {
        console.error(`[workspace] Disposing sidebar view ${viewId} failed:`, error);
      }
      host.replaceChildren();
    };
  }

  // ---- Context menus ----

  /** Shows a menu through main. */
  popupMenu: PopupMenu = (request) => this.ipc.invoke('menu:popup', request);

  /** Shows the application menu at a point in the window, for Windows' title bar button and F10. */
  showAppMenu(x: number, y: number): void {
    this.ipc.invoke('menu:showApp', { x, y }).catch(this.reportError);
  }

  /** The visible sidebar view's menu, or the edit menu when the view has none. */
  sidebarContextMenu(request: ContextMenuRequest): ContextMenuResult {
    const instance = this.sidebarInstance?.instance;
    return instance?.contextMenu ? instance.contextMenu(request) : 'edit';
  }

  /**
   * The right-click menu for a point in a tab: the tab kind's own, or else
   * the edit menu over a text field and the tab's actions elsewhere.
   */
  tabContextMenu(tabId: string, request: ContextMenuRequest): ContextMenuResult {
    const instance = this.tabs.get(tabId)?.instance;
    if (instance?.contextMenu) return instance.contextMenu(request);
    if (isEditableTarget(request.target)) return 'edit';
    return this.tabActions(tabId);
  }

  private tabActions(tabId: string): ContextMenuItem[] {
    const keys = (commandId: string): { accelerator?: string } => {
      const keybinding = this.commands.get(commandId)?.keybinding;
      return keybinding ? { accelerator: keybinding } : {};
    };
    const splitTo = (direction: 'right' | 'below') => () => {
      this.focusTab(tabId);
      this.split(direction);
    };
    return [
      {
        id: 'workspace.splitRight',
        label: this.translateKey('workspace:command.splitRight'),
        ...keys('workspace.splitRight'),
        run: splitTo('right'),
      },
      {
        id: 'workspace.splitDown',
        label: this.translateKey('workspace:command.splitDown'),
        ...keys('workspace.splitDown'),
        run: splitTo('below'),
      },
      {
        id: 'workspace.moveToNewWindow',
        label: this.t('moveToNewWindow'),
        run: async () => {
          await this.move(tabId, 'new');
        },
      },
      { type: 'separator' },
      {
        id: 'workspace.closeTab',
        label: this.t('closeTab'),
        ...keys('workspace.closeTab'),
        run: () => this.requestClose(tabId),
      },
    ];
  }

  // ---- Distraction-free mode ----

  setDistractionFree(enabled: boolean): void {
    if (enabled === this.state.distractionFree) return;
    this.setState({ distractionFree: enabled });
    this.ipc.invoke('window:setDistractionFree', { enabled }).catch(this.reportError);
  }

  // ---- Quick pick ----

  showQuickPick<T>(options: QuickPickOptions<T>): Promise<T | null> {
    this.state.quickPick?.resolve(null);
    return new Promise<T | null>((resolve) => {
      const request: QuickPickRequest = {
        id: ++this.quickPickId,
        options: options as QuickPickOptions<unknown>,
        resolve: (value) => {
          if (this.state.quickPick === request) this.setState({ quickPick: null });
          resolve(value as T | null);
        },
      };
      this.setState({ quickPick: request });
    });
  }

  // ---- Status items ----

  setStatusItem(id: string, text: string | null): void {
    if (text === null) this.statusItems.delete(id);
    else this.statusItems.set(id, text);
    this.setState({ statusItems: [...this.statusItems] });
  }

  private createServices(): WorkbenchServices {
    return {
      openTab: (kindId, init, options) =>
        this.openTab(
          kindId,
          init,
          options?.title,
          options?.split,
          options?.first,
          options?.background,
        ),
      whenRestored: () => this.whenRestored(),
      openFile: (path, options) => this.openFile(path, options),
      openFileWith: (path) => this.openFileWith(path),
      activeTab: () => this.activeTab(),
      onActiveTabChange: (listener) => {
        this.activeListeners.add(listener);
        return () => this.activeListeners.delete(listener);
      },
      listTabs: () => this.listTabs(),
      focusTab: (tabId) => this.focusTab(tabId),
      listCommands: () => [...this.commands.values()],
      runCommand: (id) => this.runCommand(id),
      showQuickPick: (options) => this.showQuickPick(options),
      showStatus: (message) => this.showStatus(message),
      setStatusItem: (id, text) => this.setStatusItem(id, text),
      showSidebarView: (viewId) => this.showSidebarView(viewId),
      translate: (key, values) => this.translateKey(key, values),
      settings: this.settings,
      projects: this.projects,
    };
  }
}
