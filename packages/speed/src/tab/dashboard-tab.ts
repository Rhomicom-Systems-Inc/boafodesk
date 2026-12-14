import {
  DASHBOARD_TAB_KIND,
  type ContextMenuRequest,
  type ContextMenuResult,
  type HistoryRange,
  type BoafodeskApi,
  type LiveSample,
  type SchedulerStatus,
  type SpeedNetwork,
  type SpeedProviderId,
  type SpeedProviderInfo,
  type SpeedTestStatus,
  type TabContext,
  type TabInstance,
  type TabKind,
} from '@boafodesk/contracts';
import {
  buildHistoryData,
  LiveBuffer,
  summarizeHistory,
  type HistoryChartData,
} from './chart-data';
import { showDialog } from './dialog';
import { button, el, field, boafodesk, setOptions, uniqueId } from './dom';
import { formatMs, formatRate, formatTime, networkLabel } from './format';
import { NetworkPanel } from './network-panel';
import type { PlotColors, PlotFactory, PlotHandle, PlotSeriesSpec } from './plot';
import { SettingsPanel } from './settings-panel';
import {
  createDashboardTabState,
  dashboardTabStateSchema,
  restoreDashboardTabState,
  type DashboardTabState,
} from './tab-state';
import '@boafodesk/ui/primitives.css';
import '../speed.css';

export interface DashboardTabDeps {
  /** Creates a chart. The real one needs a canvas, so tests pass a fake. */
  readonly createPlot: PlotFactory;
  readonly api?: () => BoafodeskApi;
}

export function createDashboardTabKind(deps: DashboardTabDeps): TabKind<DashboardTabState> {
  return {
    id: DASHBOARD_TAB_KIND,
    titleKey: 'speed:tabTitle',
    stateSchema: dashboardTabStateSchema,
    create: createDashboardTabState,
    restore: restoreDashboardTabState,
    render(host, state, context) {
      return new DashboardTab(host, state, context, deps.createPlot, (deps.api ?? boafodesk)());
    },
  };
}

const RANGES: readonly HistoryRange[] = ['24h', '7d', '30d', '1y'];
const PROVIDERS: readonly SpeedProviderId[] = ['cloudflare', 'mlab', 'librespeed'];
const CHART_HEIGHT = 220;

const RUNNING_PHASES = new Set<SpeedTestStatus['phase']>([
  'starting',
  'latency',
  'download',
  'upload',
]);

/** The theme attributes packages/ui sets on <html>. A change means new colors. */
const THEME_ATTRIBUTES = ['data-theme', 'data-glass', 'data-contrast'];

/** Used only when the page has no theme tokens, as in unit tests. */
const DEFAULT_COLORS: PlotColors = {
  text: '#b8b8b8',
  grid: '#444444',
  download: '#6ea8fe',
  upload: '#f0a35e',
  latency: '#7ee0a1',
};

interface Chart {
  readonly host: HTMLElement;
  readonly surface: HTMLElement;
  readonly legend: HTMLElement;
  readonly summary: HTMLElement;
  plot: PlotHandle | null;
}

/**
 * The speed dashboard: run a test, see live traffic and history, manage
 * networks and settings. Everything lives in main; the tab only holds a live
 * subscription, which dispose() ends.
 *
 * Test hook for end-to-end tests: after a chart finished drawing, its host
 * element (`[data-chart="live"]` or `[data-chart="history"]`) carries
 * `data-points="<number of points>"` and `data-rendered-at="<epoch ms>"`.
 * The history host also has `data-range`. A tab that is not visible defers
 * drawing, so the attributes change only once it is drawn.
 */
class DashboardTab implements TabInstance<DashboardTabState> {
  private readonly root: HTMLElement;
  private readonly t: TabContext['t'];
  private state: DashboardTabState;
  private disposed = false;

  private providers: SpeedProviderInfo[] = [];
  private networks: SpeedNetwork[] = [];
  private currentNetworkId: string | null = null;
  private status: SpeedTestStatus | null = null;
  private scheduler: SchedulerStatus | null = null;
  private history: HistoryChartData | null = null;
  private historySeq = 0;
  private starting = false;

  private readonly live = new LiveBuffer();
  private liveSubscriptionId: string | null = null;
  private liveDirty = false;
  private historyDirty = false;
  private intersecting = true;
  private sized = true;
  private readonly unsubscribe: (() => void)[] = [];
  private readonly observers: { disconnect(): void }[] = [];

  private readonly loadError = el('div', { class: 'kd-banner kd-speed-error', hidden: '' });
  private readonly providerSelect = el('select', {});
  private readonly providerHint = el('p', { class: 'kd-speed-muted', 'aria-live': 'polite' });
  private readonly runButton: HTMLButtonElement;
  private readonly cancelButton: HTMLButtonElement;
  private readonly scheduleLine = el('p', { class: 'kd-speed-muted' });
  private readonly cardHeading = el('h3', {});
  private readonly cardPhase = el('p', { 'aria-live': 'polite' });
  private readonly cardError = el('p', { class: 'kd-speed-error', role: 'alert' });
  private readonly progress = el('progress', { class: 'kd-progress', max: '1', value: '0' });
  private readonly values = {
    download: el('dd', {}),
    upload: el('dd', {}),
    latency: el('dd', {}),
    jitter: el('dd', {}),
    publicIp: el('dd', {}),
  };
  private readonly recordIp = el('input', { type: 'checkbox' });
  private readonly rangeButtons = new Map<HistoryRange, HTMLButtonElement>();
  private readonly networkSelect = el('select', {});
  private readonly exportStatus = el('p', { class: 'kd-speed-muted', 'aria-live': 'polite' });
  private readonly liveEmpty = el('p', { class: 'kd-speed-muted kd-empty-state' });
  private readonly empty = el('p', { class: 'kd-speed-muted kd-empty-state' });
  private readonly liveChart: Chart;
  private readonly historyChart: Chart;
  private readonly networkPanel: NetworkPanel;
  private readonly settingsPanel: SettingsPanel;
  private chosenProvider: SpeedProviderId;

  constructor(
    host: HTMLElement,
    state: DashboardTabState,
    private readonly context: TabContext,
    private readonly createPlot: PlotFactory,
    private readonly api: BoafodeskApi,
  ) {
    // The tab kind id is not the strings namespace, so name it on every key.
    this.t = (key, values) => context.t(`speed:${key}`, values);
    this.state = { ...state };
    const { t } = this;
    context.setTitle(t('tabTitle'));
    this.chosenProvider = context.services.settings.get<SpeedProviderId>('speed.provider');

    this.runButton = button(
      t('runTest'),
      () => void this.runTest(),
      'kd-btn-primary kd-speed-primary',
    );
    this.cancelButton = button(t('cancelTest'), () => void this.cancelTest());
    this.cancelButton.hidden = true;
    this.providerSelect.addEventListener('change', () => {
      this.chosenProvider = this.providerSelect.value as SpeedProviderId;
      this.renderProviders();
    });

    this.liveChart = this.makeChart('live', t('liveChartLabel'));
    this.historyChart = this.makeChart('history', t('historyChartLabel'));
    this.historyChart.host.dataset['range'] = state.range;

    this.root = el('div', { class: 'kd-speed', role: 'region', 'aria-label': t('tabTitle') });
    this.networkPanel = new NetworkPanel({
      api,
      t,
      dialogHost: this.root,
      onChanged: () => void this.refreshNetworks(),
      onMerged: (from, into) => this.afterMerge(from, into),
    });
    this.settingsPanel = new SettingsPanel({
      settings: context.services.settings,
      t,
      providers: () => this.providers,
      ensureConsent: (provider) => this.ensureConsent(provider),
      onUrlChanged: () => void this.refreshProviders(),
    });
    const settings = context.services.settings;
    this.recordIp.checked = settings.get<boolean>('speed.recordPublicIp');
    this.recordIp.addEventListener('change', () => void this.saveRecordIp());
    this.unsubscribe.push(
      settings.onChange('speed.recordPublicIp', () => {
        this.recordIp.checked = settings.get<boolean>('speed.recordPublicIp');
      }),
    );
    this.root.append(
      this.loadError,
      this.buildHeader(),
      this.buildCard(),
      this.buildLive(),
      this.buildHistory(),
      this.networkPanel.element,
      this.settingsPanel.element,
    );
    host.append(this.root);
    this.renderStatus();
    this.renderScheduler();
    this.renderProviders();
    this.watchVisibility();

    this.unsubscribe.push(
      api.on('speed:test', (payload) => this.onTest(payload)),
      api.on('speed:scheduler', (payload) => {
        this.scheduler = payload;
        this.renderScheduler();
      }),
      api.on('speed:result', () => void this.refreshHistory()),
      api.on('speed:networksChanged', () => void this.refreshAfterNetworkChange()),
      api.on('speed:live', (payload) => this.onLive(payload.samples)),
    );
    void this.load();
  }

  serialize(): DashboardTabState {
    return { ...this.state };
  }

  focus(): void {
    this.runButton.focus();
  }

  layout(width: number, height: number): void {
    this.sized = width > 0 && height > 0;
    if (this.sized) this.resizePlots();
    this.drawPending();
  }

  /** Text fields get the edit menu; elsewhere the menu offers the test and the export. */
  contextMenu(request: ContextMenuRequest): ContextMenuResult {
    if (request.target?.closest('input, textarea')) return 'edit';
    const { t } = this;
    return [
      this.cancelButton.hidden
        ? {
            id: 'speed.runTest',
            label: t('runTest'),
            enabled: !this.runButton.disabled,
            run: () => this.runTest(),
          }
        : { id: 'speed.cancelTest', label: t('cancelTest'), run: () => this.cancelTest() },
      { id: 'speed.exportCsv', label: t('exportCsv'), run: () => this.exportCsv() },
    ];
  }

  /** Ends the live subscription this tab owns. Nothing else in main depends on the tab. */
  dispose(): void {
    this.disposed = true;
    for (const stop of this.unsubscribe.splice(0)) stop();
    for (const observer of this.observers.splice(0)) observer.disconnect();
    this.settingsPanel.dispose();
    this.liveChart.plot?.destroy();
    this.historyChart.plot?.destroy();
    const id = this.liveSubscriptionId;
    this.liveSubscriptionId = null;
    if (id !== null) {
      this.api.invoke('speed:live:unsubscribe', { subscriptionId: id }).catch(() => undefined);
    }
    this.root.remove();
  }

  // ---- Layout ----

  private makeChart(kind: 'live' | 'history', label: string): Chart {
    const surface = el('div', {
      class: 'kd-speed-chart-plot',
      role: 'img',
      'aria-label': label,
    });
    const legend = el('div', { class: 'kd-speed-chart-legend' });
    const host = el('div', { class: 'kd-speed-chart', 'data-chart': kind }, surface, legend);
    return { host, surface, legend, summary: el('p', { class: 'kd-speed-sr' }), plot: null };
  }

  private buildHeader(): HTMLElement {
    const { t } = this;
    return el(
      'header',
      { class: 'kd-speed-header' },
      el('h2', {}, t('tabTitle')),
      el(
        'div',
        { class: 'kd-speed-row' },
        field(t('providerLabel'), this.providerSelect),
        this.runButton,
        this.cancelButton,
      ),
      this.providerHint,
      this.scheduleLine,
    );
  }

  private buildCard(): HTMLElement {
    const { t } = this;
    this.progress.setAttribute('aria-label', t('progressLabel'));
    const item = (label: string, value: HTMLElement): HTMLElement =>
      el('div', { class: 'kd-speed-metric' }, el('dt', {}, label), value);
    const hintId = uniqueId('kd-speed-record-ip-hint');
    this.recordIp.setAttribute('aria-describedby', hintId);
    return el(
      'section',
      { class: 'kd-speed-section kd-card', 'aria-label': t('testCardLabel') },
      this.cardHeading,
      this.cardPhase,
      this.progress,
      this.cardError,
      el(
        'dl',
        { class: 'kd-speed-metrics' },
        item(t('download'), this.values.download),
        item(t('upload'), this.values.upload),
        item(t('latency'), this.values.latency),
        item(t('jitter'), this.values.jitter),
        item(t('publicIp'), this.values.publicIp),
      ),
      el(
        'div',
        { class: 'kd-speed-checks' },
        field(t('recordPublicIp'), this.recordIp),
        el('p', { class: 'kd-speed-muted', id: hintId }, t('recordPublicIpHint')),
      ),
    );
  }

  /** The dashboard's switch for speed.recordPublicIp. */
  private async saveRecordIp(): Promise<void> {
    const settings = this.context.services.settings;
    try {
      await settings.set('speed.recordPublicIp', this.recordIp.checked);
    } catch {
      this.recordIp.checked = settings.get<boolean>('speed.recordPublicIp');
      this.cardError.textContent = this.t('settingsFailed');
    }
  }

  private buildLive(): HTMLElement {
    const headingId = uniqueId('kd-speed-live-heading');
    return el(
      'section',
      { class: 'kd-speed-section kd-card', 'aria-labelledby': headingId },
      el('h3', { id: headingId }, this.t('liveHeading')),
      this.liveEmpty,
      this.liveChart.host,
      this.liveChart.summary,
    );
  }

  private buildHistory(): HTMLElement {
    const { t } = this;
    const headingId = uniqueId('kd-speed-history-heading');
    const group = el('div', {
      class: 'kd-speed-ranges',
      role: 'group',
      'aria-label': t('rangeLabel'),
    });
    for (const range of RANGES) {
      const label = t(`range.${range}`);
      const node = button(label, () => this.setRange(range));
      node.dataset['label'] = label;
      this.rangeButtons.set(range, node);
      group.append(node);
    }
    this.networkSelect.addEventListener('change', () => {
      this.update({ networkId: this.networkSelect.value === '' ? null : this.networkSelect.value });
      this.renderNetworkPanel();
      void this.refreshHistory();
    });
    this.updateRangeButtons();
    return el(
      'section',
      { class: 'kd-speed-section kd-card', 'aria-labelledby': headingId },
      el('h3', { id: headingId }, t('historyHeading')),
      el(
        'div',
        { class: 'kd-speed-row' },
        group,
        field(t('networkFilterLabel'), this.networkSelect),
        button(t('exportCsv'), () => void this.exportCsv()),
      ),
      this.exportStatus,
      this.empty,
      this.historyChart.host,
      this.historyChart.summary,
    );
  }

  // ---- Loading ----

  private setLoadError(message: string | null): void {
    if (message === null) {
      this.loadError.textContent = '';
      this.loadError.hidden = true;
      this.loadError.removeAttribute('role');
      return;
    }
    this.loadError.textContent = message;
    this.loadError.hidden = false;
    this.loadError.setAttribute('role', 'alert');
  }

  private async load(): Promise<void> {
    this.setLoadError(null);
    await Promise.all([
      this.guard(async () => {
        this.status = await this.api.invoke('speed:test:current');
        this.renderStatus();
      }),
      this.guard(async () => {
        this.scheduler = await this.api.invoke('speed:scheduler:status');
        this.renderScheduler();
      }),
      this.refreshProviders(),
      this.refreshNetworks(),
      this.subscribeLive(),
    ]);
    await this.refreshHistory();
  }

  /** Runs a load step. A failure shows one generic message and never throws. */
  private async guard(step: () => Promise<void>): Promise<void> {
    try {
      await step();
    } catch {
      if (!this.disposed) this.setLoadError(this.t('loadFailed'));
    }
  }

  private async refreshProviders(): Promise<void> {
    await this.guard(async () => {
      const providers = await this.api.invoke('speed:providers');
      if (this.disposed) return;
      this.providers = providers;
      this.renderProviders();
      this.settingsPanel.refresh();
    });
  }

  private async refreshNetworks(): Promise<void> {
    await this.guard(async () => {
      const { networks, currentId } = await this.api.invoke('speed:networks:list');
      if (this.disposed) return;
      this.networks = networks;
      this.currentNetworkId = currentId;
      if (this.state.networkId !== null && !networks.some((n) => n.id === this.state.networkId)) {
        this.update({ networkId: null });
      }
      this.renderNetworks();
    });
  }

  private async refreshAfterNetworkChange(): Promise<void> {
    await this.refreshNetworks();
    await this.refreshHistory();
  }

  private async refreshHistory(): Promise<void> {
    const seq = (this.historySeq += 1);
    try {
      const response = await this.api.invoke('speed:history', {
        range: this.state.range,
        networkId: this.state.networkId,
      });
      if (this.disposed || seq !== this.historySeq) return;
      this.history = buildHistoryData(response);
      this.historyDirty = true;
      this.renderStatus();
      this.drawPending();
    } catch {
      if (!this.disposed && seq === this.historySeq) {
        this.setLoadError(this.t('loadFailed'));
      }
    }
  }

  private async subscribeLive(): Promise<void> {
    try {
      const { subscriptionId, samples } = await this.api.invoke('speed:live:subscribe');
      if (this.disposed) {
        this.api.invoke('speed:live:unsubscribe', { subscriptionId }).catch(() => undefined);
        return;
      }
      this.liveSubscriptionId = subscriptionId;
      this.onLive(samples);
    } catch {
      this.liveDirty = true;
      this.drawPending();
    }
  }

  // ---- Events ----

  private onLive(samples: readonly LiveSample[]): void {
    this.live.append(samples);
    this.liveDirty = true;
    this.drawPending();
  }

  private onTest(status: SpeedTestStatus): void {
    this.status = status;
    if (!RUNNING_PHASES.has(status.phase)) this.starting = false;
    this.renderStatus();
  }

  private afterMerge(from: string, into: string): void {
    if (this.state.networkId === from) this.update({ networkId: into });
    void this.refreshAfterNetworkChange();
  }

  private update(next: Partial<DashboardTabState>): void {
    this.state = { ...this.state, ...next };
    this.context.stateChanged();
  }

  // ---- Actions ----

  private setRange(range: HistoryRange): void {
    if (range === this.state.range) return;
    this.update({ range });
    this.historyChart.host.dataset['range'] = range;
    this.updateRangeButtons();
    void this.refreshHistory();
  }

  private isRunning(): boolean {
    return this.starting || (this.status !== null && RUNNING_PHASES.has(this.status.phase));
  }

  private async runTest(): Promise<void> {
    if (this.isRunning()) return;
    const provider = this.chosenProvider;
    this.starting = true;
    this.renderStatus();
    try {
      if (!(await this.ensureConsent(provider))) {
        this.starting = false;
        this.renderStatus();
        this.providerSelect.focus();
        return;
      }
      await this.api.invoke('speed:test:start', { provider });
      this.starting = this.status !== null && RUNNING_PHASES.has(this.status.phase);
    } catch {
      this.starting = false;
      this.cardError.textContent = this.t('startFailed');
    }
    if (!this.disposed) this.renderStatus(this.cardError.textContent ?? '');
  }

  private async cancelTest(): Promise<void> {
    const testId = this.status?.testId;
    if (!testId) return;
    try {
      await this.api.invoke('speed:test:cancel', { testId });
    } catch {
      // The test ended on its own, and its final status arrives as an event.
    }
  }

  /** Shows the privacy notice if the provider has no consent yet. True when the provider may be used. */
  private async ensureConsent(provider: SpeedProviderId): Promise<boolean> {
    try {
      this.providers = await this.api.invoke('speed:providers');
    } catch {
      // Fall back to the list from the last refresh.
    }
    if (this.providers.find((item) => item.id === provider)?.consented === true) return true;
    const t = this.t;
    const name = t(`provider.${provider}`);
    const accepted = await showDialog(this.root, {
      title: t('consentTitle', { provider: name }),
      paragraphs: [t(`consent.${provider}`)],
      confirmLabel: t('consentAccept'),
      cancelLabel: t('consentDecline'),
      focus: 'confirm',
    });
    if (!accepted) return false;
    try {
      await this.api.invoke('speed:consent', { provider });
    } catch {
      return false;
    }
    await this.refreshProviders();
    return true;
  }

  private async exportCsv(): Promise<void> {
    try {
      const { path } = await this.api.invoke('speed:export', {
        range: this.state.range,
        networkId: this.state.networkId,
      });
      this.exportStatus.textContent = path === null ? '' : this.t('exportSaved', { path });
    } catch {
      this.exportStatus.textContent = this.t('exportFailed');
    }
  }

  // ---- Rendering ----

  private renderProviders(): void {
    const { t } = this;
    const options = PROVIDERS.map((id) => {
      const available = this.providers.find((item) => item.id === id)?.available !== false;
      const name = t(`provider.${id}`);
      return {
        value: id,
        label: available
          ? name
          : t(id === 'librespeed' ? 'providerNeedsUrlOption' : 'providerUnavailableOption', {
              provider: name,
            }),
        disabled: !available,
      };
    });
    const chosenOk =
      options.find((option) => option.value === this.chosenProvider)?.disabled === false;
    if (!chosenOk) {
      this.chosenProvider = (options.find((option) => !option.disabled)?.value ??
        'cloudflare') as SpeedProviderId;
    }
    setOptions(this.providerSelect, options, this.chosenProvider);
    const librespeedDown =
      this.providers.find((item) => item.id === 'librespeed')?.available === false;
    this.providerHint.textContent = librespeedDown ? t('providerNeedsUrl') : '';
  }

  private renderScheduler(): void {
    const { t } = this;
    const s = this.scheduler;
    const parts: string[] = [];
    if (s === null || !s.enabled) parts.push(t('scheduleOff'));
    else {
      if (s.nextRunAt !== null) parts.push(t('scheduleNext', { time: formatTime(s.nextRunAt) }));
      if (s.lastRunAt !== null) parts.push(t('scheduleLast', { time: formatTime(s.lastRunAt) }));
    }
    if (s?.lastSkip) {
      parts.push(
        t('scheduleSkipped', {
          time: formatTime(s.lastSkip.at),
          reason: t(`skip.${s.lastSkip.reason}`),
        }),
      );
    }
    this.scheduleLine.textContent = parts.join(' · ');
  }

  private renderStatus(startError = ''): void {
    const { t } = this;
    const status = this.status;
    const running = this.isRunning();
    this.runButton.disabled = running;
    this.cancelButton.hidden = !(status !== null && RUNNING_PHASES.has(status.phase));
    const none = t('notMeasured');
    const rate = (bps: number | null): string => formatRate(bps) || none;
    if (status !== null) {
      this.cardHeading.textContent = RUNNING_PHASES.has(status.phase)
        ? t('testCardLabel')
        : t('lastResultLabel');
      this.cardPhase.textContent = t(`phase.${status.phase}`);
      this.progress.value = status.progress;
      this.progress.hidden = !RUNNING_PHASES.has(status.phase);
      this.cardError.textContent =
        status.phase === 'error'
          ? t('testFailed', { message: status.message ?? t('startFailed') })
          : startError;
      this.values.download.textContent = rate(status.downloadBps);
      this.values.upload.textContent = rate(status.uploadBps);
      this.values.latency.textContent = formatMs(status.latencyMs) || none;
      const index =
        status.resultId !== undefined && this.history
          ? this.history.id.indexOf(status.resultId)
          : -1;
      this.values.jitter.textContent =
        (index >= 0 ? formatMs(this.history?.jitter[index] ?? null) : '') || none;
      this.values.publicIp.textContent =
        (index >= 0 ? this.history?.publicIp[index] : null) ?? none;
      return;
    }
    // No test yet in this run of the app: show the newest stored result.
    this.cardError.textContent = startError;
    this.progress.hidden = true;
    const h = this.history;
    const last = h ? h.x.length - 1 : -1;
    if (h && last >= 0) {
      this.cardHeading.textContent = t('lastResultLabel');
      this.cardPhase.textContent = formatTime((h.x[last] ?? 0) * 1000);
      const mbps = (value: number | null | undefined): string =>
        value === null || value === undefined ? none : formatRate(value * 1e6);
      this.values.download.textContent = mbps(h.download[last]);
      this.values.upload.textContent = mbps(h.upload[last]);
      this.values.latency.textContent = formatMs(h.latency[last] ?? null) || none;
      this.values.jitter.textContent = formatMs(h.jitter[last] ?? null) || none;
      this.values.publicIp.textContent = h.publicIp[last] ?? none;
    } else {
      this.cardHeading.textContent = t('testCardLabel');
      this.cardPhase.textContent = t('testIdle');
      for (const value of Object.values(this.values)) value.textContent = none;
    }
  }

  private updateRangeButtons(): void {
    for (const [range, node] of this.rangeButtons) {
      node.setAttribute('aria-pressed', String(range === this.state.range));
    }
  }

  private renderNetworks(): void {
    const { t } = this;
    const options = [
      { value: '', label: t('allNetworks') },
      ...this.networks.map((network) => {
        const label = networkLabel(network, t);
        return {
          value: network.id,
          label: network.id === this.currentNetworkId ? t('currentSuffix', { name: label }) : label,
        };
      }),
    ];
    setOptions(this.networkSelect, options, this.state.networkId ?? '');
    this.renderNetworkPanel();
  }

  private renderNetworkPanel(): void {
    const selected = this.networks.find((network) => network.id === this.state.networkId) ?? null;
    this.networkPanel.update(selected, this.networks);
  }

  // ---- Charts ----

  private watchVisibility(): void {
    if (typeof IntersectionObserver !== 'undefined') {
      const observer = new IntersectionObserver((entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        this.intersecting = entry.isIntersecting;
        this.drawPending();
      });
      observer.observe(this.root);
      this.observers.push(observer);
    }
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(() => this.resizePlots());
      observer.observe(this.liveChart.host);
      observer.observe(this.historyChart.host);
      this.observers.push(observer);
    }
    if (typeof MutationObserver !== 'undefined') {
      const observer = new MutationObserver(() => this.recolor());
      observer.observe(document.documentElement, { attributeFilter: THEME_ATTRIBUTES });
      this.observers.push(observer);
    }
  }

  /** uPlot takes colors only at creation, so a theme change rebuilds the plots. */
  private recolor(): void {
    for (const chart of [this.liveChart, this.historyChart]) {
      if (!chart.plot) continue;
      chart.plot.destroy();
      chart.plot = null;
    }
    this.liveDirty = true;
    this.historyDirty = this.history !== null;
    this.drawPending();
  }

  private resizePlots(): void {
    for (const chart of [this.liveChart, this.historyChart]) {
      const width = chart.host.clientWidth;
      if (width > 0) chart.plot?.resize(width, CHART_HEIGHT);
    }
  }

  private colors(): PlotColors {
    const style = getComputedStyle(this.root);
    const read = (name: string, fallback: string): string =>
      style.getPropertyValue(name).trim() || fallback;
    return {
      text: read('--kd-speed-muted', DEFAULT_COLORS.text),
      grid: read('--kd-border', DEFAULT_COLORS.grid),
      download: read('--kd-speed-download', DEFAULT_COLORS.download),
      upload: read('--kd-speed-upload', DEFAULT_COLORS.upload),
      latency: read('--kd-speed-latency', DEFAULT_COLORS.latency),
    };
  }

  private plotFor(chart: Chart, series: readonly PlotSeriesSpec[]): PlotHandle {
    if (!chart.plot) {
      chart.plot = this.createPlot(chart.surface, {
        height: CHART_HEIGHT,
        colors: this.colors(),
        series,
        mbpsAxisLabel: this.t('axisMbps'),
        msAxisLabel: this.t('axisMs'),
        legendHost: chart.legend,
      });
    }
    return chart.plot;
  }

  /** Draws what changed since the last draw, but only while the tab can be seen. The data stays buffered. */
  private drawPending(): void {
    if (this.disposed || !this.intersecting || !this.sized) return;
    if (this.liveDirty) {
      this.liveDirty = false;
      this.drawLive();
    }
    if (this.historyDirty) {
      this.historyDirty = false;
      this.drawHistory();
    }
  }

  private drawLive(): void {
    const { t } = this;
    const data = this.live.toData();
    const count = data.x.length;
    const wasHidden = this.liveChart.host.hidden;
    this.liveEmpty.textContent = count === 0 ? t('liveSummaryEmpty') : '';
    this.liveChart.host.hidden = count === 0;
    this.plotFor(this.liveChart, [
      { label: t('seriesReceive'), color: 'download', scale: 'mbps', dash: [] },
      { label: t('seriesSend'), color: 'upload', scale: 'mbps', dash: [6, 4] },
    ]).setData(data.x, [data.rx, data.tx]);
    if (wasHidden && count > 0 && this.liveChart.host.clientWidth > 0) {
      this.liveChart.plot?.resize(this.liveChart.host.clientWidth, CHART_HEIGHT);
    }
    const latest = this.live.latest();
    this.liveChart.summary.textContent = latest
      ? t('liveSummary', { down: formatRate(latest.rx * 1e6), up: formatRate(latest.tx * 1e6) })
      : t('liveSummaryEmpty');
    this.markDrawn(this.liveChart.host, data.x.length);
  }

  private drawHistory(): void {
    const { t } = this;
    const data = this.history;
    if (!data) return;
    const count = data.x.length;
    const wasHidden = this.historyChart.host.hidden;
    this.empty.textContent = count === 0 ? t('historyEmpty') : '';
    this.historyChart.host.hidden = count === 0;
    if (count > 0) {
      this.plotFor(this.historyChart, [
        { label: t('download'), color: 'download', scale: 'mbps', dash: [] },
        { label: t('upload'), color: 'upload', scale: 'mbps', dash: [6, 4] },
        { label: t('latency'), color: 'latency', scale: 'ms', dash: [2, 3] },
      ]).setData(data.x, [data.download, data.upload, data.latency]);
      if (wasHidden && this.historyChart.host.clientWidth > 0) {
        this.historyChart.plot?.resize(this.historyChart.host.clientWidth, CHART_HEIGHT);
      }
      const summary = summarizeHistory(data);
      const mbps = (value: number | null): string =>
        value === null ? t('notMeasured') : formatRate(value * 1e6);
      const ms = (value: number | null): string =>
        value === null ? t('notMeasured') : formatMs(value);
      this.historyChart.summary.textContent = t('historySummary', {
        count,
        down: mbps(summary.download.latest),
        up: mbps(summary.upload.latest),
        latency: ms(summary.latency.latest),
        avgDown: mbps(summary.download.average),
        avgUp: mbps(summary.upload.average),
        avgLatency: ms(summary.latency.average),
      });
    } else {
      this.historyChart.summary.textContent = t('historyEmpty');
    }
    this.markDrawn(this.historyChart.host, count);
  }

  private markDrawn(host: HTMLElement, points: number): void {
    host.dataset['points'] = String(points);
    host.dataset['renderedAt'] = String(Date.now());
  }
}
