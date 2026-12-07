import type { DockviewApi } from 'dockview-react';
import {
  unavailableWorkbenchServices,
  type InvokeResponse,
  type KentedeskApi,
  type SerializedTab,
  type TabContext,
  type TabKind,
} from '@kentedesk/contracts';
import { restoreTab, serializeTab, type TabRecord } from './serialize';
import type { Translate } from './translate';

export type WindowInfo = InvokeResponse<'window:list'>[number];

export interface PanelParams {
  tabId: string;
  dirty?: boolean;
}

interface OpenTab extends TabRecord {
  readonly host: HTMLDivElement;
  error: string | null;
}

function kentedesk(): KentedeskApi {
  return (window as unknown as { kentedesk: KentedeskApi }).kentedesk;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Owns the tabs of one window outside React: their DOM hosts, their
 * TabInstances and the moves between windows.
 *
 * Closing and moving differ only in what happens to live sessions. Both
 * remove the panel and call dispose(), which never ends a session. A close
 * also calls the instance's close() when it has one, so a terminal's shell
 * ends; a move leaves the session running for the target window to attach.
 */
export class WorkbenchController {
  private readonly tabs = new Map<string, OpenTab>();
  private readonly moving = new Set<string>();
  private readonly pendingAdopt: SerializedTab[] = [];
  private api: DockviewApi | null = null;

  constructor(
    readonly kinds: ReadonlyMap<string, TabKind<unknown>>,
    readonly translate: Translate,
    private readonly onStatus: (message: string | null) => void,
  ) {}

  t = (key: string, values?: Record<string, string | number>): string =>
    this.translate('workspace', key, values);

  /** Subscribes to tabs sent by main. Returns the unsubscribe function. */
  connect(): () => void {
    const off = kentedesk().on('tab:adopt', ({ tab }) => this.adopt(tab));
    // Main holds tabs sent to this window until it is told the listener exists.
    kentedesk()
      .invoke('window:ready')
      .catch((error: unknown) => this.onStatus(errorText(error)));
    return off;
  }

  setApi(api: DockviewApi): void {
    this.api = api;
    api.onDidRemovePanel((panel) => this.onPanelRemoved(panel.id));
    api.onDidActivePanelChange(({ panel }) => {
      if (panel) this.tabs.get(panel.id)?.instance?.focus?.();
    });
    for (const tab of this.pendingAdopt.splice(0)) this.adopt(tab);
  }

  async listWindows(): Promise<WindowInfo[]> {
    const all = await kentedesk().invoke('window:list');
    return all.filter((w) => w.windowId !== kentedesk().windowId);
  }

  /** Opens a new tab of `kindId`. */
  open(kindId: string): void {
    const kind = this.kinds.get(kindId);
    if (!kind) {
      this.onStatus(this.t('unknownKind', { kind: kindId }));
      return;
    }
    let state: unknown;
    try {
      state = kind.create();
    } catch (error) {
      this.onStatus(errorText(error));
      return;
    }
    this.add(crypto.randomUUID(), kind.id, this.translate(kind.id, kind.titleKey), state, null);
  }

  /** Mounts a tab's host into its panel. Renders the tab the first time. */
  attach(tabId: string, container: HTMLElement): () => void {
    const tab = this.tabs.get(tabId);
    if (!tab) return () => undefined;
    container.append(tab.host);
    if (!tab.instance && tab.error === null) this.renderTab(tab);
    return () => {
      if (tab.host.parentElement === container) container.removeChild(tab.host);
    };
  }

  close(tabId: string): void {
    this.api?.getPanel(tabId)?.api.close();
  }

  /** Sends a tab to another window, or a new one. The tab stays here if main refuses. */
  async move(tabId: string, target: number | 'new'): Promise<boolean> {
    const tab = this.tabs.get(tabId);
    if (!tab || !this.api) return false;
    let serialized: SerializedTab;
    try {
      serialized = serializeTab(tab);
    } catch (error) {
      this.onStatus(this.t('moveFailed', { message: errorText(error) }));
      return false;
    }
    try {
      await kentedesk().invoke('tab:transfer', {
        tab: serialized,
        ...(target === 'new' ? {} : { targetWindowId: target }),
      });
    } catch (error) {
      this.onStatus(this.t('moveFailed', { message: errorText(error) }));
      return false;
    }
    this.onStatus(null);
    const panel = this.api.getPanel(tabId);
    this.moving.add(tabId);
    if (panel) this.api.removePanel(panel);
    return true;
  }

  /** Recreates a tab sent from another window. */
  adopt(tab: SerializedTab): void {
    if (!this.api) {
      this.pendingAdopt.push(tab);
      return;
    }
    const id = this.tabs.has(tab.id) ? crypto.randomUUID() : tab.id;
    const restored = restoreTab(tab, this.kinds);
    if (restored.ok) {
      this.add(id, tab.kind, tab.title, restored.state, null);
    } else {
      this.add(id, tab.kind, tab.title, tab.state, restored.error);
    }
  }

  private add(
    id: string,
    kindId: string,
    title: string,
    state: unknown,
    error: string | null,
  ): void {
    if (!this.api) return;
    const host = document.createElement('div');
    host.className = 'kd-tab-host';
    host.dataset['tabId'] = id;
    host.dataset['tabKind'] = kindId;
    const tab: OpenTab = { id, kindId, title, initialState: state, instance: null, host, error };
    if (error !== null) host.textContent = this.t('renderFailed', { message: error });
    this.tabs.set(id, tab);
    this.api.addPanel<PanelParams>({ id, component: 'tab', title, params: { tabId: id } });
  }

  private renderTab(tab: OpenTab): void {
    const kind = this.kinds.get(tab.kindId);
    if (!kind) {
      tab.error = this.t('unknownKind', { kind: tab.kindId });
      tab.host.textContent = tab.error;
      return;
    }
    const context: TabContext = {
      tabId: tab.id,
      setTitle: (title) => {
        tab.title = title;
        this.api?.getPanel(tab.id)?.api.setTitle(title);
      },
      setDirty: (dirty) => {
        this.api?.getPanel(tab.id)?.api.updateParameters({ tabId: tab.id, dirty });
      },
      symbolsChanged: () => undefined,
      stateChanged: () => undefined,
      services: unavailableWorkbenchServices(),
      t: (key, values) => this.translate(kind.id, key, values),
    };
    try {
      tab.instance = kind.render(tab.host, tab.initialState, context);
    } catch (error) {
      tab.error = errorText(error);
      tab.host.textContent = this.t('renderFailed', { message: tab.error });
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
      if (!instance) return;
      const fail = (error: unknown): void => this.onStatus(errorText(error));
      try {
        if (!moved) Promise.resolve(instance.close?.()).catch(fail);
        instance.dispose();
      } catch (error) {
        fail(error);
      }
    }, 0);
  }
}
