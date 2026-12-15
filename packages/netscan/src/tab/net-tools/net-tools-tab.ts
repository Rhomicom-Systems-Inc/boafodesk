import {
  NET_TOOLS_TAB_KIND,
  type BoafodeskApi,
  type CloseRisk,
  type NetToolsCapabilities,
  type TabContext,
  type TabInstance,
  type TabKind,
} from '@boafodesk/contracts';
import { boafodesk, el, errorMessage, uniqueId } from '../dom';
import { DnsPage } from './dns-page';
import { ToolPage, type Page, type PageEnv } from './page';
import { PingPage } from './ping-page';
import { PortsPage } from './ports-page';
import { SubnetPage } from './subnet-page';
import {
  createNetToolsTabState,
  NET_TOOLS_PAGES,
  netToolsTabStateSchema,
  restoreNetToolsTabState,
  type NetToolsPage,
  type NetToolsTabState,
} from './state';
import { TlsPage } from './tls-page';
import { TraceroutePage } from './traceroute-page';
import '@boafodesk/ui/primitives.css';
import '../../netscan.css';

export interface NetToolsTabDeps {
  readonly api?: () => BoafodeskApi;
}

export function createNetToolsTabKind(deps: NetToolsTabDeps = {}): TabKind<NetToolsTabState> {
  return {
    id: NET_TOOLS_TAB_KIND,
    titleKey: 'netscan:netToolsTitle',
    stateSchema: netToolsTabStateSchema,
    create: createNetToolsTabState,
    restore: restoreNetToolsTabState,
    render(host, state, context) {
      return new NetToolsTab(host, state, context, (deps.api ?? boafodesk)());
    },
  };
}

/**
 * The network tools tab: a page switcher over six tools. Every page is built
 * when the tab opens and the inactive ones are only hidden, so a ping keeps
 * running while another page is on show. Inputs are saved, results are not.
 */
class NetToolsTab implements TabInstance<NetToolsTabState> {
  private readonly root: HTMLElement;
  private readonly t: TabContext['t'];
  private readonly ping: PingPage;
  private readonly traceroute: TraceroutePage;
  private readonly dns: DnsPage;
  private readonly ports: PortsPage;
  private readonly tls: TlsPage;
  private readonly subnet: SubnetPage;
  private readonly pages: Record<NetToolsPage, Page>;
  private readonly tabs = new Map<NetToolsPage, HTMLButtonElement>();
  private readonly tablist = el('div', { class: 'kd-nettools-tabs', role: 'tablist' });
  private readonly notice = el('p', { class: 'kd-netscan-error', role: 'alert' });
  private visible: NetToolsPage[] = [...NET_TOOLS_PAGES];
  private current: NetToolsPage;
  private disposed = false;

  constructor(
    host: HTMLElement,
    state: NetToolsTabState,
    private readonly context: TabContext,
    private readonly api: BoafodeskApi,
  ) {
    this.t = (key, values) => context.t(`netscan:${key}`, values);
    const { t } = this;
    context.setTitle(t('netToolsTitle'));
    this.current = state.page;

    const env: PageEnv = { t, api, changed: () => context.stateChanged() };
    this.ping = new PingPage(env, state.ping);
    this.traceroute = new TraceroutePage(env, state.traceroute);
    this.dns = new DnsPage(env, state.dns);
    this.ports = new PortsPage(env, state.ports);
    this.tls = new TlsPage(env, state.tls);
    this.subnet = new SubnetPage(env, state.subnet);
    this.pages = {
      ping: this.ping,
      traceroute: this.traceroute,
      dns: this.dns,
      ports: this.ports,
      tls: this.tls,
      subnet: this.subnet,
    };

    this.tablist.setAttribute('aria-label', t('nt.pagesLabel'));
    for (const id of NET_TOOLS_PAGES) {
      const page = this.pages[id];
      const tabId = uniqueId('kd-nettools-tab');
      const panelId = uniqueId('kd-nettools-panel');
      const tab = el(
        'button',
        {
          type: 'button',
          role: 'tab',
          id: tabId,
          'aria-controls': panelId,
          class: 'kd-nettools-tab',
        },
        t(`nt.page.${id}`),
      );
      tab.addEventListener('click', () => this.select(id));
      tab.addEventListener('keydown', (event) => this.onKey(event, id));
      this.tabs.set(id, tab);
      page.root.setAttribute('role', 'tabpanel');
      page.root.id = panelId;
      page.root.setAttribute('aria-labelledby', tabId);
    }

    this.root = el('div', {
      class: 'kd-netscan kd-nettools',
      role: 'region',
      'aria-label': t('netToolsTitle'),
    });
    this.root.append(el('h2', {}, t('netToolsTitle')), this.tablist, this.notice);
    this.layoutPages();
    host.append(this.root);
    void this.loadCapabilities();
  }

  serialize(): NetToolsTabState {
    return {
      page: this.current,
      ping: this.ping.inputs(),
      traceroute: this.traceroute.inputs(),
      dns: this.dns.inputs(),
      ports: this.ports.inputs(),
      tls: this.tls.inputs(),
      subnet: this.subnet.inputs(),
    };
  }

  focus(): void {
    this.pages[this.current].focus();
  }

  /** Ends every run, so closing the tab leaves nothing running in scan-host. */
  async close(): Promise<void> {
    await Promise.all(Object.values(this.pages).map((page) => page.cancel()));
  }

  dispose(): void {
    this.disposed = true;
    for (const page of Object.values(this.pages)) page.dispose();
    this.root.remove();
  }

  closeRisks(): readonly CloseRisk[] {
    const running = Object.values(this.pages).filter(
      (page) => page instanceof ToolPage && page.isRunning(),
    ).length;
    return running === 0
      ? []
      : [{ kind: 'process', label: this.t('nt.closeRisk', { count: running }) }];
  }

  private async loadCapabilities(): Promise<void> {
    try {
      const capabilities = await this.api.invoke('nettools:capabilities');
      if (!this.disposed) this.applyCapabilities(capabilities);
    } catch (error) {
      if (!this.disposed) {
        this.notice.textContent = this.t('nt.error.capabilitiesFailed', {
          message: errorMessage(error),
        });
      }
    }
  }

  private applyCapabilities(capabilities: NetToolsCapabilities): void {
    const { t } = this;
    this.ping.setBlocked(!capabilities.ping);
    this.ping.setNote(capabilities.ping ? null : t('nt.ping.unavailable'));
    const missing = capabilities.traceroute === 'missing';
    this.traceroute.setBlocked(missing);
    this.traceroute.setNote(missing ? t('nt.traceroute.missing') : null);
    this.visible = NET_TOOLS_PAGES.filter(
      (id) => id !== 'traceroute' || capabilities.traceroute !== 'hidden',
    );
    if (!this.visible.includes(this.current)) this.current = 'ping';
    this.layoutPages();
  }

  /** Puts the tabs and panels of the visible pages in the tab. */
  private layoutPages(): void {
    this.tablist.replaceChildren(...this.visible.map((id) => this.tabs.get(id)!));
    for (const id of NET_TOOLS_PAGES) {
      const page = this.pages[id];
      if (!this.visible.includes(id)) page.root.remove();
      else if (page.root.parentElement !== this.root) this.root.append(page.root);
    }
    this.showCurrent();
  }

  /** Marks the current tab and shows its panel. */
  private showCurrent(): void {
    for (const [id, tab] of this.tabs) {
      const selected = id === this.current;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      this.pages[id].root.hidden = !selected;
    }
  }

  private select(id: NetToolsPage, focusTab = false): void {
    if (!this.visible.includes(id)) return;
    this.current = id;
    this.showCurrent();
    if (focusTab) this.tabs.get(id)?.focus();
    this.context.stateChanged();
  }

  /** Arrow keys move between pages, Home and End jump to the first and last. */
  private onKey(event: KeyboardEvent, id: NetToolsPage): void {
    const index = this.visible.indexOf(id);
    const last = this.visible.length - 1;
    let next: number;
    switch (event.key) {
      case 'ArrowRight':
        next = index === last ? 0 : index + 1;
        break;
      case 'ArrowLeft':
        next = index === 0 ? last : index - 1;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = last;
        break;
      default:
        return;
    }
    event.preventDefault();
    const target = this.visible[next];
    if (target !== undefined) this.select(target, true);
  }
}
