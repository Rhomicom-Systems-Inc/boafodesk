import type { ScanHost } from '@boafodesk/contracts';
import { el, uniqueId, type Translate } from './dom';
import {
  bestName,
  portText,
  SORT_COLUMNS,
  viewHosts,
  type SortColumn,
  type SortDirection,
} from './hosts';

const ROW_HEIGHT = 28;
const OVERSCAN = 6;
/** Used when the element has no layout yet, as in unit tests. */
const FALLBACK_VIEWPORT = 400;

export type Schedule = (run: () => void) => void;

export interface ResultsTableOptions {
  readonly t: Translate;
  /** Runs a callback before the next paint. */
  readonly schedule: Schedule;
  readonly onSelectionChange: () => void;
}

/**
 * The host grid. Only the rows in view are in the DOM, and changes are applied
 * at most once per frame, so a /16 with thousands of hosts stays responsive.
 * Rows are plain ARIA grid rows; the grid itself holds focus and points at the
 * active row with aria-activedescendant.
 *
 * Test hook: the grid carries data-row-count (rows after the filter) and the
 * rows in the DOM carry data-ip.
 */
export class ResultsTable {
  readonly element: HTMLElement;
  private readonly grid: HTMLElement;
  private readonly scroller: HTMLElement;
  private readonly headerGroup: HTMLElement;
  private readonly body: HTMLElement;
  private readonly empty: HTMLElement;
  private readonly headerCells = new Map<SortColumn, HTMLElement>();
  private readonly idPrefix = uniqueId('kd-netscan-row');

  private source: ReadonlyMap<string, ScanHost> = new Map();
  private view: ScanHost[] = [];
  private viewIndex = new Map<string, number>();
  private selected = new Set<string>();
  private anchor: string | null = null;
  private active: string | null = null;
  private filter = '';
  private column: SortColumn = 'ip';
  private direction: SortDirection = 'asc';
  private viewDirty = true;
  private scheduled = false;
  private disposed = false;
  private emptyText: string;

  constructor(private readonly options: ResultsTableOptions) {
    const { t } = options;
    this.emptyText = t('resultsEmpty');
    this.body = el('div', { class: 'kd-netscan-body', role: 'rowgroup' });
    this.empty = el('p', { class: 'kd-netscan-muted kd-netscan-empty', 'aria-live': 'polite' });
    const headerRow = el('div', {
      class: 'kd-netscan-row-grid kd-netscan-header',
      role: 'row',
      'aria-rowindex': '1',
    });
    for (const column of SORT_COLUMNS) {
      const sort = el(
        'button',
        { type: 'button', class: 'kd-netscan-sort' },
        t(`column.${column}`),
      );
      sort.addEventListener('click', () => this.sortBy(column));
      const cell = el(
        'div',
        { role: 'columnheader', 'aria-sort': 'none', class: 'kd-netscan-cell' },
        sort,
      );
      this.headerCells.set(column, cell);
      headerRow.append(cell);
    }
    this.headerGroup = el('div', { class: 'kd-netscan-header-group', role: 'rowgroup' }, headerRow);
    this.scroller = el(
      'div',
      { class: 'kd-netscan-scroller', role: 'presentation' },
      this.headerGroup,
      this.body,
    );
    this.grid = el(
      'div',
      {
        class: 'kd-netscan-grid',
        role: 'grid',
        tabindex: '0',
        'aria-label': t('gridLabel'),
        'aria-multiselectable': 'true',
        'aria-colcount': String(SORT_COLUMNS.length),
        'aria-rowcount': '1',
      },
      this.scroller,
    );
    this.element = el('div', { class: 'kd-netscan-table' }, this.grid, this.empty);
    this.updateSortIndicators();
    this.scroller.addEventListener('scroll', () => this.requestRender());
    this.body.addEventListener('click', (event) => this.onClick(event));
    this.grid.addEventListener('keydown', (event) => this.onKeyDown(event));
    this.grid.addEventListener('focus', () => this.requestRender());
  }

  /** Points the table at a map of hosts. The map may change; call refresh() after it does. */
  setSource(hosts: ReadonlyMap<string, ScanHost>, emptyText: string): void {
    this.source = hosts;
    this.emptyText = emptyText;
    this.pruneSelection();
    this.refresh();
  }

  /** Recomputes the view before the next paint. Safe to call for every batch. */
  refresh(): void {
    this.viewDirty = true;
    this.requestRender();
  }

  setFilter(text: string): void {
    this.filter = text;
    this.refresh();
  }

  /** Total rows after the filter and rows before it. */
  counts(): { shown: number; total: number } {
    this.ensureView();
    let total = 0;
    for (const host of this.source.values()) if (host.alive) total += 1;
    return { shown: this.view.length, total };
  }

  selectedHosts(): ScanHost[] {
    const hosts: ScanHost[] = [];
    for (const ip of this.selected) {
      const host = this.source.get(ip);
      if (host) hosts.push(host);
    }
    return hosts;
  }

  /** Selects exactly these addresses, e.g. when the tab restores. */
  select(ips: readonly string[]): void {
    this.selected = new Set(ips.filter((ip) => this.source.has(ip)));
    this.active = ips[0] ?? null;
    this.anchor = this.active;
    this.requestRender();
    this.options.onSelectionChange();
  }

  /** The row element that holds `target`, as its IP, or null. */
  rowIp(target: Element | null): string | null {
    return target?.closest<HTMLElement>('[data-ip]')?.dataset['ip'] ?? null;
  }

  /** Makes a right-clicked row part of the selection, as a file list does. */
  selectForMenu(ip: string): void {
    if (this.selected.has(ip)) {
      this.active = ip;
    } else {
      this.selected = new Set([ip]);
      this.active = ip;
      this.anchor = ip;
      this.requestRender();
      this.options.onSelectionChange();
    }
  }

  /** Draws pending changes now, e.g. before the caller selects text in a row. */
  renderNow(): void {
    this.render();
  }

  focus(): void {
    this.grid.focus();
  }

  dispose(): void {
    this.disposed = true;
    this.element.remove();
  }

  private pruneSelection(): void {
    let changed = false;
    for (const ip of this.selected) {
      if (!this.source.has(ip)) {
        this.selected.delete(ip);
        changed = true;
      }
    }
    if (this.active !== null && !this.source.has(this.active)) this.active = null;
    if (changed) this.options.onSelectionChange();
  }

  private sortBy(column: SortColumn): void {
    if (this.column === column) {
      this.direction = this.direction === 'asc' ? 'desc' : 'asc';
    } else {
      this.column = column;
      this.direction = 'asc';
    }
    this.updateSortIndicators();
    this.refresh();
  }

  private updateSortIndicators(): void {
    for (const [column, cell] of this.headerCells) {
      cell.setAttribute(
        'aria-sort',
        column !== this.column ? 'none' : this.direction === 'asc' ? 'ascending' : 'descending',
      );
    }
  }

  private requestRender(): void {
    if (this.scheduled || this.disposed) return;
    this.scheduled = true;
    this.options.schedule(() => {
      this.scheduled = false;
      if (!this.disposed) this.render();
    });
  }

  private ensureView(): void {
    if (!this.viewDirty) return;
    this.viewDirty = false;
    this.view = viewHosts(this.source.values(), this.filter, this.column, this.direction);
    this.viewIndex = new Map(this.view.map((host, index) => [host.ip, index]));
  }

  private render(): void {
    this.ensureView();
    const { t } = this.options;
    const count = this.view.length;
    this.grid.setAttribute('aria-rowcount', String(count + 1));
    this.grid.dataset['rowCount'] = String(count);
    this.body.style.height = `${count * ROW_HEIGHT}px`;
    this.empty.hidden = count > 0;
    this.empty.textContent =
      count > 0
        ? ''
        : this.filter !== '' && this.source.size > 0
          ? t('resultsNoMatch')
          : this.emptyText;
    const headerHeight = this.headerGroup.offsetHeight;
    const viewport = this.scroller.clientHeight || FALLBACK_VIEWPORT;
    const bodyScrollTop = Math.max(0, this.scroller.scrollTop - headerHeight);
    const bodyViewport = Math.max(ROW_HEIGHT, viewport - headerHeight);
    const first = Math.max(0, Math.floor(bodyScrollTop / ROW_HEIGHT) - OVERSCAN);
    const last = Math.min(count, Math.ceil((bodyScrollTop + bodyViewport) / ROW_HEIGHT) + OVERSCAN);
    const rows: HTMLElement[] = [];
    for (let index = first; index < last; index += 1) {
      const host = this.view[index];
      if (host) rows.push(this.buildRow(host, index));
    }
    this.body.replaceChildren(...rows);
    const activeRow = this.active === null ? null : this.rowId(this.active);
    if (activeRow !== null && this.body.querySelector(`[id="${activeRow}"]`)) {
      this.grid.setAttribute('aria-activedescendant', activeRow);
    } else {
      this.grid.removeAttribute('aria-activedescendant');
    }
  }

  private rowId(ip: string): string {
    return `${this.idPrefix}-${ip.replaceAll('.', '-')}`;
  }

  private buildRow(host: ScanHost, index: number): HTMLElement {
    const { t } = this.options;
    const cell = (text: string, extra = ''): HTMLElement =>
      el('div', { role: 'gridcell', class: `kd-netscan-cell ${extra}`.trim() }, text);
    const rtt = host.rttMs === null ? '' : t('rttValue', { ms: Math.round(host.rttMs * 10) / 10 });
    const row = el(
      'div',
      {
        id: this.rowId(host.ip),
        role: 'row',
        class: 'kd-netscan-row-grid kd-netscan-grid-row',
        'data-ip': host.ip,
        'aria-rowindex': String(index + 2),
        'aria-selected': String(this.selected.has(host.ip)),
      },
      cell(host.ip, 'kd-netscan-ip'),
      cell(bestName(host) ?? ''),
      cell(host.mac ?? '', 'kd-netscan-mac'),
      cell(host.vendor ?? ''),
      cell(rtt, 'kd-netscan-rtt'),
      cell(portText(host, (port, service) => t('portWithService', { port, service }))),
    );
    row.style.top = `${index * ROW_HEIGHT}px`;
    row.style.height = `${ROW_HEIGHT}px`;
    if (this.active === host.ip) row.classList.add('kd-netscan-active');
    return row;
  }

  private onClick(event: MouseEvent): void {
    const ip = this.rowIp(event.target instanceof Element ? event.target : null);
    if (ip === null) return;
    this.grid.focus();
    this.choose(ip, event.shiftKey, event.ctrlKey || event.metaKey);
  }

  /** Applies a plain, shift (range) or ctrl (toggle) choice of one row. */
  private choose(ip: string, range: boolean, toggle: boolean): void {
    this.ensureView();
    if (range && this.anchor !== null) {
      const from = this.viewIndex.get(this.anchor);
      const to = this.viewIndex.get(ip);
      if (from !== undefined && to !== undefined) {
        const [low, high] = from < to ? [from, to] : [to, from];
        this.selected = new Set(this.view.slice(low, high + 1).map((host) => host.ip));
      }
    } else if (toggle) {
      if (this.selected.has(ip)) this.selected.delete(ip);
      else this.selected.add(ip);
      this.anchor = ip;
    } else {
      this.selected = new Set([ip]);
      this.anchor = ip;
    }
    this.active = ip;
    this.requestRender();
    this.options.onSelectionChange();
  }

  private onKeyDown(event: KeyboardEvent): void {
    if (event.target !== this.grid) return;
    this.ensureView();
    const count = this.view.length;
    if (count === 0) return;
    const current = this.active === null ? -1 : (this.viewIndex.get(this.active) ?? -1);
    const page = Math.max(
      1,
      Math.floor((this.scroller.clientHeight || FALLBACK_VIEWPORT) / ROW_HEIGHT) - 1,
    );
    let next: number;
    switch (event.key) {
      case 'ArrowDown':
        next = Math.min(count - 1, current + 1);
        break;
      case 'ArrowUp':
        next = Math.max(0, current - 1);
        break;
      case 'PageDown':
        next = Math.min(count - 1, Math.max(0, current) + page);
        break;
      case 'PageUp':
        next = Math.max(0, Math.max(0, current) - page);
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = count - 1;
        break;
      case ' ': {
        const host = this.view[Math.max(0, current)];
        if (host) {
          event.preventDefault();
          this.choose(host.ip, false, true);
        }
        return;
      }
      case 'a':
      case 'A':
        if (event.ctrlKey || event.metaKey) {
          event.preventDefault();
          this.selected = new Set(this.view.map((host) => host.ip));
          this.requestRender();
          this.options.onSelectionChange();
        }
        return;
      default:
        return;
    }
    event.preventDefault();
    const host = this.view[next];
    if (!host) return;
    this.choose(host.ip, event.shiftKey, false);
    this.reveal(next);
  }

  private reveal(index: number): void {
    const headerHeight = this.headerGroup.offsetHeight;
    const rowTop = index * ROW_HEIGHT;
    const bottom = headerHeight + rowTop + ROW_HEIGHT;
    const viewport = this.scroller.clientHeight || FALLBACK_VIEWPORT;
    if (rowTop < this.scroller.scrollTop) this.scroller.scrollTop = rowTop;
    else if (bottom > this.scroller.scrollTop + viewport) {
      this.scroller.scrollTop = bottom - viewport;
    }
  }
}
