import {
  FULL_SCAN_MAX_ADDRESSES,
  openAddress,
  SCANNER_TAB_KIND,
  type BoafodeskApi,
  type ContextMenuItem,
  type ContextMenuRequest,
  type ContextMenuResult,
  type LinkKind,
  type LocalSubnet,
  type OuiStatus,
  type PortProfile,
  type SavedScan,
  type SavedScanSummary,
  type ScanHost,
  type ScanSource,
  type ScanStatus,
  type TabContext,
  type TabInstance,
  type TabKind,
  type TargetCheck,
} from '@boafodesk/contracts';
import { parsePortList } from '../shared/port-list';
import { renderDiff } from './diff-view';
import { showDialog } from './dialog';
import { boafodesk, button, el, errorMessage, field, setOptions, uniqueId } from './dom';
import { hostLinks, mergeHosts, webUrls } from './hosts';
import { openNetTools } from './net-tools/open-command';
import { ResultsTable, type Schedule } from './results-table';
import {
  createScannerTabState,
  PORT_PROFILE_KINDS,
  restoreScannerTabState,
  scannerTabStateSchema,
  type ScannerTabState,
} from './tab-state';
import '@boafodesk/ui/primitives.css';
import '../netscan.css';

export interface ScannerTabDeps {
  readonly api?: () => BoafodeskApi;
  /** Runs a callback before the next paint. Tests pass a microtask. */
  readonly schedule?: Schedule;
  /** Pause after the last keystroke before the target is checked. */
  readonly checkDelayMs?: number;
}

export function createScannerTabKind(deps: ScannerTabDeps = {}): TabKind<ScannerTabState> {
  return {
    id: SCANNER_TAB_KIND,
    titleKey: 'netscan:tabTitle',
    stateSchema: scannerTabStateSchema,
    create: createScannerTabState,
    restore: restoreScannerTabState,
    render(host, state, context) {
      return new ScannerTab(host, state, context, (deps.api ?? boafodesk)(), {
        schedule: deps.schedule ?? ((run) => void requestAnimationFrame(run)),
        checkDelayMs: deps.checkDelayMs ?? 250,
      });
    },
  };
}

function labelled(node: HTMLButtonElement, label: string): HTMLButtonElement {
  node.setAttribute('aria-label', label);
  return node;
}

/** Longest scan name main accepts. */
const SCAN_NAME_MAX = 128;

const RUNNING = new Set<ScanStatus['phase']>(['discovery', 'names', 'ports']);
const FINISHED = new Set<ScanStatus['phase']>(['done', 'cancelled']);
/** Most tabs one action opens, so a large selection cannot flood the window. */
export const MAX_OPENED_TABS = 8;
const CURRENT = 'current';

interface Timing {
  readonly schedule: Schedule;
  readonly checkDelayMs: number;
}

/**
 * The IP scanner tab. Scans and saved scans live in main. The tab keeps a
 * map of hosts by IP, built from scanner:current when it opens and from the
 * scanner:hosts batches after that, so a tab opened mid-scan or moved to
 * another window shows the same state.
 *
 * Test hooks for end-to-end tests: the host grid is `[role="grid"]` with
 * `data-row-count`, and its rows carry `data-ip`.
 */
class ScannerTab implements TabInstance<ScannerTabState> {
  private readonly root: HTMLElement;
  private readonly t: TabContext['t'];
  private state: ScannerTabState;
  private disposed = false;
  private checkTimer: ReturnType<typeof setTimeout> | null = null;
  private checkSeq = 0;
  private uiScheduled = false;
  private readonly unsubscribe: (() => void)[] = [];
  private readonly hints: HTMLElement[] = [];
  private customPortsHint: HTMLElement | null = null;
  /** The scan this tab follows before its first status arrives. */
  private pendingId: string | null = null;

  private subnets: LocalSubnet[] = [];
  private check: TargetCheck | null = null;
  private checking = false;
  private starting = false;
  private status: ScanStatus | null = null;
  private readonly liveHosts = new Map<string, ScanHost>();
  private saved: SavedScanSummary[] = [];
  private savedView: SavedScan | null = null;
  private readonly savedHosts = new Map<string, ScanHost>();
  private oui: OuiStatus | null = null;
  private ouiError: string | null = null;

  private readonly table: ResultsTable;
  private readonly subnetSelect = el('select', { class: 'kd-select' });
  private readonly targetInput = el('input', {
    type: 'text',
    class: 'kd-input kd-netscan-input',
    spellcheck: 'false',
    autocomplete: 'off',
  });
  private readonly scopeBadge = el('span', { class: 'kd-badge', hidden: '' });
  private readonly checkLine = el('p', { class: 'kd-netscan-muted', 'aria-live': 'polite' });
  private readonly profileSelect = el('select', { class: 'kd-select' });
  private readonly customPortsInput = el('input', {
    type: 'text',
    class: 'kd-input kd-netscan-input',
    spellcheck: 'false',
    maxlength: '1024',
  });
  private readonly portsError = el('p', { class: 'kd-netscan-error', role: 'alert' });
  private readonly customPortsField: HTMLElement;
  private readonly resolveNames = el('input', { type: 'checkbox', class: 'kd-checkbox' });
  private readonly startButton: HTMLButtonElement;
  private readonly cancelButton: HTMLButtonElement;
  private readonly startError = el('p', { class: 'kd-netscan-error', role: 'alert' });
  private readonly progress = el('progress', { class: 'kd-progress', max: '1', value: '0' });
  private readonly phaseLine = el('span', { class: 'kd-netscan-muted', 'aria-live': 'polite' });
  private readonly hostsBadge = el('span', { class: 'kd-badge', hidden: '' });
  private readonly portsBadge = el('span', { class: 'kd-badge', hidden: '' });
  private readonly countLine = el('p', { class: 'kd-netscan-muted' });
  private readonly permission = el('section', {
    class: 'kd-netscan-section kd-card kd-netscan-warning',
  });
  private readonly ouiNotice = el('section', { class: 'kd-netscan-section kd-card' });
  private readonly savedBanner = el('p', { class: 'kd-banner kd-netscan-banner', hidden: '' });
  private readonly filterInput = el('input', {
    type: 'search',
    class: 'kd-input kd-netscan-input',
  });
  private readonly resultsCount = el('p', { class: 'kd-netscan-muted', 'aria-live': 'polite' });
  private readonly exportButton: HTMLButtonElement;
  private readonly saveButton: HTMLButtonElement;
  private readonly statusLine = el('p', { class: 'kd-netscan-muted', 'aria-live': 'polite' });
  private readonly details = el('section', { class: 'kd-netscan-section kd-card' });
  private readonly savedList = el('ul', { class: 'kd-netscan-saved' });
  private readonly savedEmpty = el('p', { class: 'kd-netscan-muted' });
  private readonly beforeSelect = el('select', { class: 'kd-select' });
  private readonly afterSelect = el('select', { class: 'kd-select' });
  private readonly compareButton: HTMLButtonElement;
  private readonly compareResult = el('div', { 'aria-live': 'polite' });

  constructor(
    host: HTMLElement,
    state: ScannerTabState,
    private readonly context: TabContext,
    private readonly api: BoafodeskApi,
    private readonly timing: Timing,
  ) {
    // The tab kind id is not the strings namespace, so name it on every key.
    this.t = (key, values) => context.t(`netscan:${key}`, values);
    this.state = { ...state };
    const { t } = this;
    context.setTitle(t('tabTitle'));

    this.table = new ResultsTable({
      t,
      schedule: timing.schedule,
      onSelectionChange: () => this.scheduleUi(),
    });
    // A submit button, so Enter in a field starts the scan through the form's submit handler.
    this.startButton = button(t('start'), () => undefined, 'kd-btn-primary kd-netscan-primary');
    this.startButton.type = 'submit';
    this.cancelButton = button(t('cancel'), () => void this.cancelScan());
    this.exportButton = button(t('exportCsv'), () => void this.exportCsv());
    this.saveButton = button(t('saveScan'), () => void this.saveScan());
    this.compareButton = button(t('compareRun'), () => void this.compare());
    this.customPortsField = field(t('customPortsLabel'), this.customPortsInput);
    this.customPortsInput.setAttribute('aria-describedby', this.hint(t('customPortsHint')));
    this.customPortsHint = this.hints[this.hints.length - 1] ?? null;

    this.targetInput.value = state.target;
    this.customPortsInput.value = state.customPorts;
    this.resolveNames.checked = state.resolveNames;
    setOptions(
      this.profileSelect,
      PORT_PROFILE_KINDS.map((kind) => ({ value: kind, label: t(`ports.${kind}`) })),
      state.profile,
    );
    this.bindForm();

    this.root = el('div', { class: 'kd-netscan', role: 'region', 'aria-label': t('tabTitle') });
    this.root.append(
      el('h2', {}, t('tabTitle')),
      this.permission,
      this.ouiNotice,
      this.buildTargetBar(),
      this.buildProgress(),
      this.buildResults(),
      this.details,
      this.buildSaved(),
    );
    host.append(this.root);
    this.renderAll();

    this.unsubscribe.push(
      api.on('scanner:progress', (payload) => this.onProgress(payload)),
      api.on('scanner:hosts', (payload) => this.onHosts(payload.scanId, payload.hosts)),
      api.on('scanner:savedChanged', () => void this.refreshSaved()),
      api.on('scanner:oui', (payload) => {
        this.oui = payload;
        this.renderOui();
      }),
    );
    void this.load();
  }

  serialize(): ScannerTabState {
    return { ...this.state };
  }

  focus(): void {
    this.targetInput.focus();
  }

  /** Ends a scan this tab started. Scans of other tabs are left running. */
  async close(): Promise<void> {
    const { scanId } = this.state;
    if (scanId === null || this.status?.scanId !== scanId || !RUNNING.has(this.status.phase))
      return;
    try {
      await this.api.invoke('scanner:cancel', { scanId });
    } catch {
      // The scan ended on its own meanwhile, so there is nothing left to cancel.
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.checkTimer !== null) clearTimeout(this.checkTimer);
    for (const stop of this.unsubscribe.splice(0)) stop();
    this.table.dispose();
    this.root.remove();
  }

  /** Text fields get the edit menu. A host row offers copy and the host actions. */
  contextMenu(request: ContextMenuRequest): ContextMenuResult {
    const { t } = this;
    const target = request.target;
    if (target?.closest('input, textarea')) return 'edit';
    const ip = this.table.rowIp(target);
    if (ip === null || !target) {
      return [
        this.isRunning()
          ? { id: 'netscan.cancel', label: t('cancel'), run: () => this.cancelScan() }
          : {
              id: 'netscan.start',
              label: t('start'),
              enabled: this.canStart(),
              run: () => this.start(),
            },
        {
          id: 'netscan.export',
          label: t('exportCsv'),
          enabled: this.exportSource() !== null,
          run: () => this.exportCsv(),
        },
      ];
    }
    this.table.selectForMenu(ip);
    this.table.renderNow();
    const selected = this.table.selectedHosts();
    const onMac = target.closest('.kd-netscan-mac') !== null;
    // The render above rebuilt the rows, so the clicked element is gone: find the row again.
    const row = this.root.querySelector(`[data-ip="${ip}"]`);
    const cell = row?.querySelector(onMac ? '.kd-netscan-mac' : '.kd-netscan-ip');
    const first = selected[0];
    if (cell) document.getSelection()?.selectAllChildren(cell);
    const items: ContextMenuItem[] = [
      {
        id: 'netscan.copy',
        label: onMac ? t('copyMac') : t('copyIp'),
        role: 'copy',
        enabled: onMac ? first?.mac !== null && first?.mac !== undefined : true,
      },
      { type: 'separator' },
      ...this.actionItems(selected),
    ];
    return items;
  }

  // ---- Layout ----

  private hint(text: string): string {
    const id = uniqueId('kd-netscan-hint');
    this.hints.push(el('p', { id, class: 'kd-netscan-muted' }, text));
    return id;
  }

  private buildTargetBar(): HTMLElement {
    const { t } = this;
    this.targetInput.setAttribute('aria-describedby', this.hint(t('targetHint')));
    const form = el(
      'form',
      { class: 'kd-netscan-section kd-card', 'aria-label': t('targetBarLabel') },
      el(
        'div',
        { class: 'kd-netscan-section-header' },
        el('h3', {}, t('targetBarLabel')),
        this.scopeBadge,
      ),
      el(
        'div',
        { class: 'kd-netscan-controls' },
        field(t('subnetLabel'), this.subnetSelect),
        field(t('targetLabel'), this.targetInput),
        field(t('portsLabel'), this.profileSelect),
        this.customPortsField,
        field(t('resolveNamesLabel'), this.resolveNames),
        this.startButton,
        this.cancelButton,
      ),
      ...this.hints,
      this.checkLine,
      this.portsError,
      this.startError,
    );
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.start();
    });
    return form;
  }

  private buildProgress(): HTMLElement {
    const { t } = this;
    this.progress.setAttribute('aria-label', t('progressLabel'));
    return el(
      'section',
      { class: 'kd-netscan-section kd-card', 'aria-label': t('progressSection') },
      el(
        'div',
        { class: 'kd-netscan-section-header' },
        el('h3', {}, t('progressSection')),
        el('div', { class: 'kd-netscan-badges' }, this.phaseLine, this.hostsBadge, this.portsBadge),
      ),
      this.progress,
      this.countLine,
    );
  }

  private buildResults(): HTMLElement {
    const { t } = this;
    this.filterInput.setAttribute('placeholder', t('filterPlaceholder'));
    this.filterInput.addEventListener('input', () => {
      this.table.setFilter(this.filterInput.value);
      this.scheduleUi();
    });
    return el(
      'section',
      { class: 'kd-netscan-section kd-card', 'aria-label': t('resultsLabel') },
      el('h3', {}, t('resultsHeading')),
      this.savedBanner,
      el(
        'div',
        { class: 'kd-netscan-controls' },
        field(t('filterLabel'), this.filterInput),
        this.saveButton,
        this.exportButton,
      ),
      this.resultsCount,
      this.statusLine,
      this.table.element,
    );
  }

  private buildSaved(): HTMLElement {
    const { t } = this;
    this.savedEmpty.textContent = t('savedEmpty');
    return el(
      'section',
      { class: 'kd-netscan-section kd-card', 'aria-label': t('savedLabel') },
      el('h3', {}, t('savedHeading')),
      this.savedEmpty,
      this.savedList,
      el('h3', {}, t('compareHeading')),
      el(
        'div',
        { class: 'kd-netscan-controls' },
        field(t('compareBefore'), this.beforeSelect),
        field(t('compareAfter'), this.afterSelect),
        this.compareButton,
      ),
      this.compareResult,
    );
  }

  // ---- Form ----

  private bindForm(): void {
    this.subnetSelect.addEventListener('change', () => {
      if (this.subnetSelect.value === '') return;
      this.targetInput.value = this.subnetSelect.value;
      this.onTargetChanged();
    });
    this.targetInput.addEventListener('input', () => this.onTargetChanged());
    this.profileSelect.addEventListener('change', () => {
      this.state = {
        ...this.state,
        profile: this.profileSelect.value as ScannerTabState['profile'],
      };
      this.context.stateChanged();
      this.renderForm();
    });
    this.customPortsInput.addEventListener('input', () => {
      this.state = { ...this.state, customPorts: this.customPortsInput.value };
      this.context.stateChanged();
      this.renderForm();
    });
    this.resolveNames.addEventListener('change', () => {
      this.state = { ...this.state, resolveNames: this.resolveNames.checked };
      this.context.stateChanged();
    });
  }

  private onTargetChanged(): void {
    const target = this.targetInput.value.trim();
    this.state = { ...this.state, target };
    this.context.stateChanged();
    this.syncSubnetSelect();
    this.check = null;
    this.checkSeq += 1;
    if (this.checkTimer !== null) clearTimeout(this.checkTimer);
    this.checking = target !== '';
    this.renderForm();
    if (target === '') return;
    this.checkTimer = setTimeout(() => void this.runCheck(target), this.timing.checkDelayMs);
  }

  private async runCheck(target: string): Promise<void> {
    const seq = this.checkSeq;
    try {
      const result = await this.api.invoke('scanner:targets:check', { target });
      if (this.disposed || seq !== this.checkSeq) return;
      this.check = result;
    } catch (error) {
      if (this.disposed || seq !== this.checkSeq) return;
      this.check = {
        error: `${this.t('checkFailed')} ${errorMessage(error)}`,
        addressCount: 0,
        scope: 'local',
      };
    }
    this.checking = false;
    this.renderForm();
  }

  private syncSubnetSelect(): void {
    const { t } = this;
    const options = [
      { value: '', label: t('subnetCustom') },
      ...this.subnets.map((subnet) => ({
        value: subnet.cidr,
        label: t(subnet.primary ? 'subnetPrimary' : 'subnetOther', {
          cidr: subnet.cidr,
          interface: subnet.interface,
        }),
      })),
    ];
    const matches = this.subnets.some((subnet) => subnet.cidr === this.state.target);
    setOptions(this.subnetSelect, options, matches ? this.state.target : '');
  }

  private profile(): PortProfile | null {
    switch (this.state.profile) {
      case 'custom': {
        const ports = this.state.customPorts.trim();
        return ports === '' || !parsePortList(ports).ok ? null : { kind: 'custom', ports };
      }
      case 'none':
      case 'common':
      case 'full':
        return { kind: this.state.profile };
    }
  }

  private isRunning(): boolean {
    return this.status !== null && RUNNING.has(this.status.phase);
  }

  private canStart(): boolean {
    return (
      !this.starting &&
      !this.isRunning() &&
      this.state.target !== '' &&
      !this.checking &&
      (this.check === null || this.check.error === null) &&
      !this.fullScanTooLarge() &&
      this.profile() !== null
    );
  }

  /** Main refuses a full port scan of more than FULL_SCAN_MAX_ADDRESSES addresses. */
  private fullScanTooLarge(): boolean {
    return (
      this.state.profile === 'full' &&
      this.check !== null &&
      this.check.error === null &&
      this.check.addressCount > FULL_SCAN_MAX_ADDRESSES
    );
  }

  private async start(): Promise<void> {
    if (!this.canStart()) return;
    const ports = this.profile();
    if (ports === null) return;
    this.starting = true;
    this.startError.textContent = '';
    this.renderForm();
    try {
      const started = await this.api.invoke('scanner:start', {
        target: this.state.target,
        ports,
        resolveNames: this.state.resolveNames,
      });
      if (this.disposed) return;
      if (started !== null) {
        this.adopt(started.scanId);
        this.state = { ...this.state, scanId: started.scanId, savedId: null };
        this.savedView = null;
        this.context.stateChanged();
      }
    } catch (error) {
      if (!this.disposed)
        this.startError.textContent = this.t('startFailed', { message: errorMessage(error) });
    }
    this.starting = false;
    this.renderAll();
  }

  private async cancelScan(): Promise<void> {
    const scanId = this.status?.scanId;
    if (scanId === undefined || !this.isRunning()) return;
    try {
      await this.api.invoke('scanner:cancel', { scanId });
    } catch (error) {
      this.startError.textContent = errorMessage(error);
    }
  }

  // ---- Scan state ----

  /** Switches to a scan this tab has not seen yet, dropping the old hosts. */
  private adopt(scanId: string): void {
    if (this.status?.scanId === scanId) return;
    this.liveHosts.clear();
    this.status = null;
    this.pendingId = scanId;
  }

  private currentId(): string | null {
    return this.status?.scanId ?? this.pendingId;
  }

  private onProgress(payload: ScanStatus): void {
    if (this.currentId() !== payload.scanId) {
      this.liveHosts.clear();
      this.savedView = null;
      this.state = { ...this.state, savedId: null };
    }
    this.pendingId = payload.scanId;
    this.status = payload;
    if (this.state.scanId !== null && this.state.scanId !== payload.scanId) {
      this.state = { ...this.state, scanId: null };
      this.context.stateChanged();
    }
    this.renderAll();
  }

  private onHosts(scanId: string, hosts: readonly ScanHost[]): void {
    if (this.currentId() !== scanId) {
      this.liveHosts.clear();
      this.status = null;
      this.pendingId = scanId;
    }
    mergeHosts(this.liveHosts, hosts);
    if (this.savedView === null) this.table.refresh();
    this.scheduleUi();
  }

  private async load(): Promise<void> {
    const failures: string[] = [];
    const attempt = async <T>(run: () => Promise<T>): Promise<T | null> => {
      try {
        return await run();
      } catch (error) {
        failures.push(errorMessage(error));
        return null;
      }
    };
    const [subnets, current, saved, oui] = await Promise.all([
      attempt(() => this.api.invoke('scanner:subnets')),
      attempt(() => this.api.invoke('scanner:current')),
      attempt(() => this.api.invoke('scanner:saved:list')),
      attempt(() => this.api.invoke('scanner:oui:status')),
    ]);
    if (this.disposed) return;
    if (subnets) this.subnets = subnets;
    if (saved) this.saved = saved;
    if (oui) this.oui = oui;
    if (current && this.status === null) {
      this.liveHosts.clear();
      mergeHosts(this.liveHosts, current.hosts);
      this.status = current.status;
      this.pendingId = current.status.scanId;
      if (this.state.scanId !== null && this.state.scanId !== current.status.scanId) {
        this.state = { ...this.state, scanId: null };
      }
    }
    if (this.state.target === '') {
      const primary = this.subnets.find((subnet) => subnet.primary) ?? this.subnets[0];
      if (primary) {
        this.state = { ...this.state, target: primary.cidr };
        this.targetInput.value = primary.cidr;
        this.context.stateChanged();
        this.onTargetChanged();
      }
    } else {
      this.onTargetChanged();
    }
    if (this.state.savedId !== null) await this.openSaved(this.state.savedId, true);
    if (failures[0] !== undefined)
      this.statusLine.textContent = this.t('loadFailed', { message: failures[0] });
    this.renderAll();
  }

  // ---- Rendering ----

  private scheduleUi(): void {
    if (this.uiScheduled || this.disposed) return;
    this.uiScheduled = true;
    this.timing.schedule(() => {
      this.uiScheduled = false;
      if (!this.disposed) this.renderResultsInfo();
    });
  }

  private renderAll(): void {
    this.renderForm();
    this.renderProgress();
    this.renderPermission();
    this.renderOui();
    this.renderSaved();
    this.renderTitle();
    this.renderResultsInfo();
  }

  private renderTitle(): void {
    const target = this.status?.request.target;
    this.context.setTitle(target ? this.t('tabTitleTarget', { target }) : this.t('tabTitle'));
  }

  private renderForm(): void {
    const { t } = this;
    this.syncSubnetSelect();
    this.customPortsField.hidden = this.state.profile !== 'custom';
    if (this.customPortsHint) this.customPortsHint.hidden = this.state.profile !== 'custom';
    const running = this.isRunning();
    for (const control of [
      this.subnetSelect,
      this.targetInput,
      this.profileSelect,
      this.customPortsInput,
      this.resolveNames,
    ]) {
      control.disabled = running || this.starting;
    }
    this.startButton.disabled = !this.canStart();
    this.renderPortsError();
    this.cancelButton.hidden = !running;
    this.startButton.hidden = running;
    const check = this.check;
    this.checkLine.classList.remove('kd-netscan-error', 'kd-netscan-warn');
    if (this.state.target === '') {
      this.checkLine.textContent = '';
      this.scopeBadge.hidden = true;
      this.targetInput.removeAttribute('aria-invalid');
    } else if (this.checking || check === null) {
      this.checkLine.textContent = t('checking');
      this.scopeBadge.hidden = true;
      this.targetInput.removeAttribute('aria-invalid');
    } else if (check.error !== null) {
      this.checkLine.textContent = check.error;
      this.checkLine.classList.add('kd-netscan-error');
      this.scopeBadge.hidden = true;
      this.targetInput.setAttribute('aria-invalid', 'true');
    } else {
      this.targetInput.removeAttribute('aria-invalid');
      const count =
        check.addressCount === 1
          ? t('addressCountOne')
          : t('addressCount', { count: check.addressCount });
      const scope = t(`scope.${check.scope}`);
      this.checkLine.textContent =
        check.scope === 'local'
          ? `${count}, ${scope}`
          : `${count}. ${t('scopeWarning', { scope })}`;
      if (check.scope !== 'local') this.checkLine.classList.add('kd-netscan-warn');
      if (this.fullScanTooLarge()) {
        this.checkLine.textContent += ` ${t('fullScanTooLarge', { max: FULL_SCAN_MAX_ADDRESSES })}`;
        this.checkLine.classList.remove('kd-netscan-warn');
        this.checkLine.classList.add('kd-netscan-error');
      }
      this.scopeBadge.textContent = t(`scopeBadge.${check.scope}`);
      this.scopeBadge.hidden = false;
    }
  }

  /** Says what is wrong with a custom port list once the user has typed one. */
  private renderPortsError(): void {
    const ports = this.state.customPorts.trim();
    const parsed = this.state.profile === 'custom' && ports !== '' ? parsePortList(ports) : null;
    const error = parsed !== null && !parsed.ok ? parsed.error : '';
    this.portsError.textContent = error;
    this.portsError.hidden = error === '';
    if (error === '') this.customPortsInput.removeAttribute('aria-invalid');
    else this.customPortsInput.setAttribute('aria-invalid', 'true');
  }

  private renderProgress(): void {
    const { t } = this;
    const status = this.status;
    if (status === null) {
      this.phaseLine.className = 'kd-netscan-muted';
      this.phaseLine.textContent = t('phaseIdle');
      this.hostsBadge.hidden = true;
      this.portsBadge.hidden = true;
      this.progress.hidden = true;
      this.countLine.textContent = '';
      return;
    }
    this.progress.hidden = false;
    this.progress.max = Math.max(1, status.total);
    this.progress.value = Math.min(status.done, Math.max(1, status.total));
    this.phaseLine.className = 'kd-badge';
    this.phaseLine.textContent =
      status.phase === 'error' && status.message
        ? t('scanError', { message: status.message })
        : t(`phase.${status.phase}`);
    this.hostsBadge.textContent = t('hostsAlive', { count: status.hostsAlive });
    this.hostsBadge.hidden = false;
    let openPorts = 0;
    for (const host of this.liveHosts.values()) {
      if (host.alive && host.openPorts) openPorts += host.openPorts.length;
    }
    this.portsBadge.hidden = openPorts === 0;
    if (openPorts > 0) {
      this.portsBadge.textContent =
        openPorts === 1 ? t('openPortsCountOne') : t('openPortsCount', { count: openPorts });
    }
    this.countLine.textContent = t('progressCount', { done: status.done, total: status.total });
  }

  private renderPermission(): void {
    const { t } = this;
    const denied = this.status?.permissionDenied === true && this.savedView === null;
    this.permission.hidden = !denied;
    if (!denied) {
      this.permission.replaceChildren();
      return;
    }
    this.permission.replaceChildren(
      el('h3', {}, t('permissionTitle')),
      el('p', {}, this.api.platform === 'darwin' ? t('permissionMac') : t('permissionOther')),
    );
    this.permission.setAttribute('role', 'alert');
  }

  private renderOui(): void {
    const { t } = this;
    const oui = this.oui;
    const needsConsent = oui !== null && !oui.consented && !this.state.vendorNoticeDismissed;
    const failed = this.ouiError ?? oui?.lastError ?? null;
    const downloading = oui?.downloading === true;
    const show =
      oui !== null && (downloading || needsConsent || (failed !== null && !oui.consented));
    this.ouiNotice.hidden = !show;
    this.ouiNotice.replaceChildren();
    if (!show) return;
    this.ouiNotice.setAttribute('aria-label', t('ouiNoticeLabel'));
    if (downloading) {
      this.ouiNotice.append(el('p', { role: 'status' }, t('ouiDownloading')));
      return;
    }
    this.ouiNotice.append(el('p', {}, t('ouiNotice')));
    if (failed !== null) {
      this.ouiNotice.append(
        el('p', { class: 'kd-netscan-error', role: 'alert' }, t('ouiFailed', { message: failed })),
      );
    }
    this.ouiNotice.append(
      el(
        'div',
        { class: 'kd-netscan-controls' },
        button(
          failed === null ? t('ouiDownload') : t('ouiRetry'),
          () => void this.downloadOui(),
          'kd-btn-primary kd-netscan-primary',
        ),
        button(t('ouiNotNow'), () => {
          this.state = { ...this.state, vendorNoticeDismissed: true };
          this.context.stateChanged();
          this.renderOui();
        }),
      ),
    );
  }

  private async downloadOui(): Promise<void> {
    this.ouiError = null;
    if (this.oui) this.oui = { ...this.oui, downloading: true };
    this.renderOui();
    try {
      this.oui = await this.api.invoke('scanner:oui:download');
    } catch (error) {
      this.ouiError = errorMessage(error);
      if (this.oui) this.oui = { ...this.oui, downloading: false };
    }
    if (!this.disposed) this.renderOui();
  }

  private shownHosts(): ReadonlyMap<string, ScanHost> {
    return this.savedView === null ? this.liveHosts : this.savedHosts;
  }

  private renderResultsInfo(): void {
    const { t } = this;
    this.table.setSource(
      this.shownHosts(),
      this.status === null && this.savedView === null ? t('phaseIdle') : t('resultsEmpty'),
    );
    const { shown, total } = this.table.counts();
    this.resultsCount.textContent =
      shown === total ? t('resultsCountAll', { total }) : t('resultsCount', { shown, total });
    this.savedBanner.hidden = this.savedView === null;
    this.savedBanner.replaceChildren();
    if (this.savedView) {
      this.savedBanner.append(
        t('viewingSaved', { name: this.savedView.name }),
        ' ',
        button(t('backToCurrent'), () => this.backToCurrent()),
      );
    }
    this.saveButton.disabled =
      this.savedView !== null || this.status === null || !FINISHED.has(this.status.phase);
    this.exportButton.disabled = this.exportSource() === null;
    this.renderProgress();
    this.renderDetails();
    this.renderCompareOptions();
  }

  private renderDetails(): void {
    const { t } = this;
    const selected = this.table.selectedHosts();
    this.details.setAttribute('aria-label', t('detailsLabel'));
    this.details.replaceChildren(el('h3', {}, t('detailsLabel')));
    const first = selected[0];
    if (!first) {
      this.details.append(el('p', { class: 'kd-netscan-muted' }, t('detailsNone')));
      return;
    }
    if (selected.length === 1) {
      const value = (label: string, text: string | null): HTMLElement =>
        el(
          'div',
          { class: 'kd-netscan-metric' },
          el('dt', {}, label),
          el('dd', {}, text ?? t('notAvailable')),
        );
      this.details.append(
        el(
          'dl',
          { class: 'kd-netscan-details' },
          value(t('detailIp'), first.ip),
          value(t('detailName'), first.mdnsName ?? first.netbiosName ?? first.reverseDns),
          value(t('detailMac'), first.mac),
          value(t('detailVendor'), first.vendor),
          value(
            t('detailPorts'),
            first.openPorts === null
              ? null
              : first.openPorts
                  .map((open) =>
                    open.service === null
                      ? String(open.port)
                      : t('portWithService', { port: open.port, service: open.service }),
                  )
                  .join(', '),
          ),
        ),
      );
    } else {
      this.details.append(el('p', {}, t('detailsMany', { count: selected.length })));
    }
    const actions = el('div', { class: 'kd-netscan-controls' });
    for (const item of this.actionItems(selected)) {
      if (item.type === 'separator') continue;
      const node = button(item.label, () => void item.run?.());
      node.disabled = item.enabled === false;
      actions.append(node);
    }
    this.details.append(actions);
  }

  // ---- Host actions ----

  private actionItems(hosts: readonly ScanHost[]): ContextMenuItem[] {
    const { t } = this;
    const anyWeb = hosts.some((host) => webUrls(host).length > 0);
    const anyMac = hosts.some((host) => host.mac !== null);
    const offered = new Set(hosts.flatMap((host) => hostLinks(host).map((link) => link.kind)));
    const open = (id: string, labelKey: string, kinds: readonly LinkKind[]): ContextMenuItem[] =>
      kinds.some((kind) => offered.has(kind))
        ? [{ id, label: t(labelKey), run: () => this.openLinks(hosts, kinds) }]
        : [];
    return [
      ...open('netscan.ssh', 'openSsh', ['ssh']),
      ...open('netscan.sftp', 'openSftp', ['sftp']),
      ...open('netscan.ftp', 'openFtp', ['ftp']),
      ...open('netscan.ftps', 'openFtps', ['ftps']),
      ...open('netscan.vnc', 'openVnc', ['vnc']),
      ...open('netscan.api', 'openApi', ['http', 'https']),
      {
        id: 'netscan.browser',
        label: t('openBrowser'),
        enabled: anyWeb,
        run: () => this.openBrowser(hosts),
      },
      { id: 'netscan.wake', label: t('wake'), enabled: anyMac, run: () => this.wake(hosts) },
      {
        id: 'netscan.netTools',
        label: t('netTools'),
        enabled: hosts.length > 0,
        run: () => this.openNetTools(hosts),
      },
      {
        id: 'netscan.copyAddress',
        label: t('copyAddress'),
        enabled: hosts.length > 0,
        run: () => this.copyAddresses(hosts),
      },
    ];
  }

  private limited<T>(items: readonly T[]): readonly T[] {
    if (items.length > MAX_OPENED_TABS) {
      this.statusLine.textContent = this.t('tooManyTabs', { count: MAX_OPENED_TABS });
    }
    return items.slice(0, MAX_OPENED_TABS);
  }

  /**
   * Opens the address of `kinds` for each host that offers one. Main matches
   * it to a saved session; any other address opens a tab that waits for the
   * user before it sends anything.
   */
  private async openLinks(hosts: readonly ScanHost[], kinds: readonly LinkKind[]): Promise<void> {
    const links = hosts.flatMap((host) =>
      hostLinks(host).filter((link) => kinds.includes(link.kind)),
    );
    try {
      for (const link of this.limited(links)) {
        await openAddress(this.context.services, this.api, { text: link.text, remember: false });
      }
    } catch (error) {
      this.statusLine.textContent = errorMessage(error);
    }
  }

  /** Opens one network tools tab for the first selected host. */
  private openNetTools(hosts: readonly ScanHost[]): void {
    const first = hosts[0];
    if (first) openNetTools(this.context.services, { target: first.ip });
  }

  private async copyAddresses(hosts: readonly ScanHost[]): Promise<void> {
    try {
      await this.api.invoke('clipboard:writeText', {
        text: hosts.map((host) => host.ip).join('\n'),
      });
      this.statusLine.textContent = this.t('copiedAddresses', { count: hosts.length });
    } catch (error) {
      this.statusLine.textContent = errorMessage(error);
    }
  }

  /**
   * Hands the first web address of each host to window.open. The app's window
   * open handler passes http and https links to the system browser and opens
   * nothing inside the app, so the renderer needs no channel of its own.
   */
  private openBrowser(hosts: readonly ScanHost[]): void {
    const urls = hosts
      .map((host) => webUrls(host)[0])
      .filter((url): url is string => url !== undefined);
    for (const url of urls.slice(0, MAX_OPENED_TABS))
      window.open(url, '_blank', 'noopener,noreferrer');
  }

  private async wake(hosts: readonly ScanHost[]): Promise<void> {
    const { t } = this;
    const macs = hosts.map((host) => host.mac).filter((mac): mac is string => mac !== null);
    if (macs.length === 0) {
      this.statusLine.textContent = t('wakeNoMac');
      return;
    }
    try {
      for (const mac of macs) await this.api.invoke('scanner:wake', { mac });
      this.statusLine.textContent = t('wakeSent', { count: macs.length });
    } catch (error) {
      this.statusLine.textContent = t('wakeFailed', { message: errorMessage(error) });
    }
  }

  // ---- Saved scans, export and compare ----

  private async refreshSaved(): Promise<void> {
    try {
      const saved = await this.api.invoke('scanner:saved:list');
      if (this.disposed) return;
      this.saved = saved;
    } catch (error) {
      this.statusLine.textContent = this.t('loadFailed', { message: errorMessage(error) });
      return;
    }
    if (this.savedView !== null && !this.saved.some((item) => item.id === this.savedView?.id)) {
      this.backToCurrent();
    }
    this.renderSaved();
    this.renderCompareOptions();
  }

  private renderSaved(): void {
    const { t } = this;
    this.savedEmpty.hidden = this.saved.length > 0;
    this.savedList.replaceChildren(
      ...this.saved.map((item) => {
        const name = item.name;
        return el(
          'li',
          { 'data-saved-id': String(item.id) },
          el(
            'span',
            {},
            t('savedItem', {
              name,
              count: item.hostCount,
              target: item.target,
              time: new Date(item.startedAt).toLocaleString(),
            }),
          ),
          labelled(
            button(t('openSaved'), () => void this.openSaved(item.id, false)),
            t('openSavedLabel', { name }),
          ),
          labelled(
            button(t('renameSaved'), () => void this.renameSaved(item)),
            t('renameSavedLabel', { name }),
          ),
          labelled(
            button(t('deleteSaved'), () => void this.deleteSaved(item)),
            t('deleteSavedLabel', { name }),
          ),
        );
      }),
    );
  }

  private async openSaved(id: number, quiet: boolean): Promise<void> {
    try {
      const scan = await this.api.invoke('scanner:saved:get', { id });
      if (this.disposed) return;
      this.savedView = scan;
      this.savedHosts.clear();
      mergeHosts(this.savedHosts, scan.hosts);
      this.state = { ...this.state, savedId: id };
    } catch (error) {
      if (this.disposed) return;
      this.state = { ...this.state, savedId: null };
      if (!quiet)
        this.statusLine.textContent = this.t('loadSavedFailed', { message: errorMessage(error) });
    }
    this.context.stateChanged();
    this.renderAll();
  }

  private backToCurrent(): void {
    this.savedView = null;
    this.savedHosts.clear();
    this.state = { ...this.state, savedId: null };
    this.context.stateChanged();
    this.renderAll();
  }

  private async saveScan(): Promise<void> {
    const { t } = this;
    const status = this.status;
    if (status === null) return;
    const name = await showDialog(this.root, {
      title: t('saveTitle'),
      paragraphs: [t('saveBody')],
      confirmLabel: t('saveConfirm'),
      cancelLabel: t('dialogCancel'),
      focus: 'confirm',
      input: {
        label: t('saveName'),
        maxLength: SCAN_NAME_MAX,
        value: t('saveDefaultName', {
          target: status.request.target,
          time: new Date(status.startedAt).toLocaleString(),
        }),
      },
    });
    if (typeof name !== 'string' || name === '') return;
    try {
      const summary = await this.api.invoke('scanner:saved:save', { scanId: status.scanId, name });
      this.statusLine.textContent = t('saved', { name: summary.name });
      await this.refreshSaved();
    } catch (error) {
      this.statusLine.textContent = t('saveFailed', { message: errorMessage(error) });
    }
  }

  private async renameSaved(item: SavedScanSummary): Promise<void> {
    const { t } = this;
    const name = await showDialog(this.root, {
      title: t('renameTitle'),
      paragraphs: [],
      confirmLabel: t('renameConfirm'),
      cancelLabel: t('dialogCancel'),
      focus: 'confirm',
      input: { label: t('saveName'), value: item.name, maxLength: SCAN_NAME_MAX },
    });
    if (typeof name !== 'string' || name === '' || name === item.name) return;
    try {
      await this.api.invoke('scanner:saved:rename', { id: item.id, name });
      if (this.savedView?.id === item.id) this.savedView = { ...this.savedView, name };
      await this.refreshSaved();
      this.renderResultsInfo();
    } catch (error) {
      this.statusLine.textContent = t('renameFailed', { message: errorMessage(error) });
    }
  }

  private async deleteSaved(item: SavedScanSummary): Promise<void> {
    const { t } = this;
    const confirmed = await showDialog(this.root, {
      title: t('deleteTitle'),
      paragraphs: [t('deleteBody', { name: item.name })],
      confirmLabel: t('deleteConfirm'),
      cancelLabel: t('dialogCancel'),
      focus: 'cancel',
    });
    if (confirmed !== true) return;
    try {
      await this.api.invoke('scanner:saved:delete', { id: item.id });
      if (this.savedView?.id === item.id) this.backToCurrent();
      await this.refreshSaved();
    } catch (error) {
      this.statusLine.textContent = t('deleteFailed', { message: errorMessage(error) });
    }
  }

  private exportSource(): ScanSource | null {
    if (this.savedView) return { savedId: this.savedView.id };
    return this.status ? { scanId: this.status.scanId } : null;
  }

  private async exportCsv(): Promise<void> {
    const source = this.exportSource();
    if (source === null) return;
    try {
      const { path } = await this.api.invoke('scanner:export', source);
      this.statusLine.textContent = path === null ? '' : this.t('exportSaved', { path });
    } catch (error) {
      this.statusLine.textContent = this.t('exportFailed', { message: errorMessage(error) });
    }
  }

  private renderCompareOptions(): void {
    const { t } = this;
    const options = [
      ...(this.status ? [{ value: CURRENT, label: t('compareCurrent') }] : []),
      ...this.saved.map((item) => ({
        value: `saved:${item.id}`,
        label: t('compareSaved', { name: item.name }),
      })),
    ];
    const keep = (select: HTMLSelectElement, fallback: string | undefined): void => {
      const wanted = options.some((option) => option.value === select.value)
        ? select.value
        : (fallback ?? '');
      setOptions(select, options, wanted);
    };
    const defaultBefore = this.saved[0] ? `saved:${this.saved[0].id}` : options[0]?.value;
    const defaultAfter = this.status ? CURRENT : options[1]?.value;
    keep(this.beforeSelect, defaultBefore);
    keep(this.afterSelect, defaultAfter);
    // A kept choice can match the other side once the list changes: start again from the defaults.
    if (this.beforeSelect.value === this.afterSelect.value) {
      setOptions(this.beforeSelect, options, defaultBefore ?? '');
      setOptions(this.afterSelect, options, defaultAfter ?? '');
    }
    this.compareButton.disabled = options.length < 2;
  }

  private sourceOf(value: string): ScanSource | null {
    if (value === CURRENT) return this.status ? { scanId: this.status.scanId } : null;
    const id = Number(value.replace('saved:', ''));
    return Number.isInteger(id) && id > 0 ? { savedId: id } : null;
  }

  private async compare(): Promise<void> {
    const { t } = this;
    const before = this.sourceOf(this.beforeSelect.value);
    const after = this.sourceOf(this.afterSelect.value);
    if (!before || !after || this.beforeSelect.value === this.afterSelect.value) {
      this.compareResult.replaceChildren(el('p', { class: 'kd-netscan-error' }, t('compareSame')));
      return;
    }
    try {
      const diff = await this.api.invoke('scanner:diff', { before, after });
      if (!this.disposed) this.compareResult.replaceChildren(renderDiff(diff, t));
    } catch (error) {
      if (!this.disposed) {
        this.compareResult.replaceChildren(
          el(
            'p',
            { class: 'kd-netscan-error', role: 'alert' },
            t('compareFailed', { message: errorMessage(error) }),
          ),
        );
      }
    }
  }
}
