import type { EventPayload, BoafodeskApi, QueueAction, TransferJob } from '@boafodesk/contracts';
import { formatSize, remoteBaseName } from '../paths';
import { button, el, errorText, type Translate } from './dom';

const FINISHED = new Set<TransferJob['state']>(['done', 'error', 'cancelled']);

interface JobRow {
  readonly item: HTMLLIElement;
  readonly fileEl: HTMLElement;
  readonly directionEl: HTMLElement;
  readonly serverEl: HTMLElement;
  readonly progress: HTMLProgressElement;
  readonly doneEl: HTMLElement;
  readonly rateEl: HTMLElement;
  readonly stateEl: HTMLElement;
  readonly errorEl: HTMLElement;
}

/**
 * The shared transfer queue at the bottom of a transfer tab. It starts from
 * transfer:queue:list and then follows transfer:queue events. Pause, Resume,
 * Retry and Cancel act on the selected jobs, or on every job when none is
 * selected.
 */
export class QueuePanel {
  readonly element: HTMLElement;
  private readonly list: HTMLUListElement;
  private readonly errorLine: HTMLElement;
  private readonly summary: HTMLElement;
  private readonly actionButtons: HTMLButtonElement[];
  private readonly jobs = new Map<string, TransferJob>();
  private readonly jobRows = new Map<string, JobRow>();
  private readonly selected = new Set<string>();
  private order: string[] = [];
  private anchor = 0;
  private focusIndex = 0;
  private readonly unsubscribe: () => void;
  private pending: EventPayload<'transfer:queue'>[] | null = [];

  constructor(
    private readonly api: BoafodeskApi,
    private readonly t: Translate,
  ) {
    this.errorLine = el('p', { class: 'kd-sftp-error', role: 'alert' });
    this.summary = el('span', { class: 'kd-transfer-queue-summary', 'aria-live': 'polite' });
    this.list = el('ul', {
      class: 'kd-sftp-list kd-transfer-queue-list',
      role: 'listbox',
      'aria-multiselectable': 'true',
      'aria-label': t('queueLabel'),
      tabindex: '0',
    });
    this.list.addEventListener('keydown', (event) => this.onKeyDown(event));
    this.list.addEventListener('focus', (event) => {
      if (event.target === this.list) this.itemAt(this.focusIndex)?.focus();
    });
    this.actionButtons = [
      button(t('pause'), () => this.control('pause')),
      button(t('resume'), () => this.control('resume')),
      button(t('retry'), () => this.control('retry')),
      button(t('cancelJobs'), () => this.control('cancel')),
      button(t('removeFinished'), () => this.control('remove', false)),
    ];
    const actions = el(
      'div',
      { class: 'kd-sftp-row', role: 'toolbar', 'aria-label': t('queueActions') },
      ...this.actionButtons,
    );
    const header = el(
      'div',
      { class: 'kd-sftp-row kd-transfer-queue-header' },
      el(
        'div',
        { class: 'kd-sftp-row' },
        el('h2', { class: 'kd-transfer-heading' }, t('queueLabel')),
        this.summary,
      ),
      actions,
    );
    this.element = el(
      'section',
      { class: 'kd-transfer-queue', 'aria-label': t('queueLabel') },
      header,
      this.errorLine,
      this.list,
    );
    // Subscribe before listing so no change between the two is lost.
    this.unsubscribe = api.on('transfer:queue', (change) => {
      if (this.pending) this.pending.push(change);
      else this.apply(change);
    });
    this.render();
  }

  async load(): Promise<void> {
    try {
      const jobs = await this.api.invoke('transfer:queue:list');
      for (const job of jobs) this.jobs.set(job.jobId, job);
    } catch (error) {
      this.errorLine.textContent = errorText(error);
    }
    const pending = this.pending ?? [];
    this.pending = null;
    for (const change of pending) this.apply(change, false);
    this.render();
  }

  dispose(): void {
    this.unsubscribe();
  }

  private apply(change: EventPayload<'transfer:queue'>, render = true): void {
    for (const job of change.jobs) this.jobs.set(job.jobId, job);
    for (const jobId of change.removed) {
      this.jobs.delete(jobId);
      this.selected.delete(jobId);
    }
    if (render) this.render();
  }

  private control(action: QueueAction, useSelection = true): void {
    const jobIds = useSelection && this.selected.size > 0 ? [...this.selected] : undefined;
    this.errorLine.textContent = '';
    this.api
      .invoke('transfer:queue:control', { action, ...(jobIds ? { jobIds } : {}) })
      .catch((error: unknown) => {
        this.errorLine.textContent = errorText(error);
      });
  }

  private itemAt(index: number): HTMLElement | null {
    return this.list.querySelectorAll<HTMLElement>('[role=option]')[index] ?? null;
  }

  private render(): void {
    const hadFocus =
      this.list.contains(document.activeElement) && document.activeElement !== this.list;
    this.order = [...this.jobs.keys()];
    this.focusIndex = Math.min(this.focusIndex, Math.max(0, this.order.length - 1));
    this.anchor = Math.min(this.anchor, Math.max(0, this.order.length - 1));

    for (const [jobId, row] of this.jobRows) {
      if (!this.jobs.has(jobId)) {
        row.item.remove();
        this.jobRows.delete(jobId);
      }
    }

    this.order.forEach((jobId, index) => {
      const job = this.jobs.get(jobId);
      if (!job) return;
      let row = this.jobRows.get(jobId);
      if (!row) {
        row = this.createJobRow(job);
        this.jobRows.set(jobId, row);
      }
      this.updateJobRow(row, job, index);
      const currentAtIndex = this.list.children[index];
      if (currentAtIndex !== row.item) {
        this.list.insertBefore(row.item, currentAtIndex ?? null);
      }
    });

    this.list.tabIndex = this.order.length === 0 ? 0 : -1;
    const empty = this.jobs.size === 0;
    for (const btn of this.actionButtons) btn.disabled = empty;
    const active = [...this.jobs.values()].filter((job) => !FINISHED.has(job.state)).length;
    this.summary.textContent = empty
      ? this.t('queueEmpty')
      : this.t('queueSummary', { active, total: this.jobs.size });
    if (hadFocus && !this.list.contains(document.activeElement)) {
      this.itemAt(this.focusIndex)?.focus();
    }
  }

  private createJobRow(job: TransferJob): JobRow {
    const fileEl = el('span', { class: 'kd-sftp-name kd-transfer-job-file' });
    const directionEl = el('span', { class: 'kd-transfer-job-direction' });
    const serverEl = el('span', { class: 'kd-transfer-job-server' });
    // The text after the bar says the same, so the bar is hidden from screen readers.
    const progress = el('progress', { class: 'kd-progress', max: '1', 'aria-hidden': 'true' });
    const doneEl = el('span', { class: 'kd-sftp-size' });
    const rateEl = el('span', { class: 'kd-sftp-size' });
    const stateEl = el('span', { class: 'kd-transfer-job-state' });
    const errorEl = el('span', { class: 'kd-sftp-error' });
    const item = el(
      'li',
      {
        role: 'option',
        class: `kd-sftp-item kd-transfer-job kd-transfer-job-${job.state}`,
      },
      // The row's text is its accessible name, so what is read matches what is shown.
      fileEl,
      directionEl,
      serverEl,
      progress,
      doneEl,
      rateEl,
      stateEl,
      errorEl,
    );
    item.addEventListener('click', (event) => {
      const idx = this.order.indexOf(job.jobId);
      if (idx === -1) return;
      this.focusIndex = idx;
      if (event.shiftKey) {
        this.selectRange(idx);
      } else if (event.ctrlKey || event.metaKey) {
        this.toggle(job.jobId);
        this.anchor = idx;
      } else {
        this.selected.clear();
        this.selected.add(job.jobId);
        this.anchor = idx;
      }
      this.syncState(true);
    });
    return { item, fileEl, directionEl, serverEl, progress, doneEl, rateEl, stateEl, errorEl };
  }

  private updateJobRow(row: JobRow, job: TransferJob, index: number): void {
    const file = remoteBaseName(job.remotePath);
    const direction = this.t(job.direction === 'upload' ? 'upload' : 'download');
    const state = this.t(`job.${job.state}`);
    const total = job.bytesTotal;
    row.item.className = `kd-sftp-item kd-transfer-job kd-transfer-job-${job.state}`;
    row.item.setAttribute('aria-selected', String(this.selected.has(job.jobId)));
    row.item.tabIndex = index === this.focusIndex ? 0 : -1;

    if (row.fileEl.textContent !== file) row.fileEl.textContent = file;
    if (row.fileEl.title !== job.remotePath) row.fileEl.title = job.remotePath;
    if (row.directionEl.textContent !== direction) row.directionEl.textContent = direction;
    if (row.serverEl.textContent !== job.server) row.serverEl.textContent = job.server;

    row.progress.max = total ?? 1;
    if (total !== null) row.progress.value = Math.min(job.bytesDone, total);
    else row.progress.removeAttribute('value');

    const done =
      total === null
        ? formatSize(job.bytesDone)
        : `${formatSize(job.bytesDone)} / ${formatSize(total)}`;
    if (row.doneEl.textContent !== done) row.doneEl.textContent = done;

    const rate =
      job.state === 'running' && job.rate > 0 ? this.t('rate', { rate: formatSize(job.rate) }) : '';
    if (row.rateEl.textContent !== rate) row.rateEl.textContent = rate;
    row.rateEl.hidden = rate === '';

    if (row.stateEl.textContent !== state) row.stateEl.textContent = state;

    const errText = job.error ?? '';
    if (row.errorEl.textContent !== errText) row.errorEl.textContent = errText;
    row.errorEl.hidden = errText === '';
  }

  private selectRange(index: number): void {
    const [from, to] = index < this.anchor ? [index, this.anchor] : [this.anchor, index];
    this.selected.clear();
    for (const id of this.order.slice(from, to + 1)) this.selected.add(id);
  }

  private toggle(jobId: string): void {
    if (this.selected.has(jobId)) this.selected.delete(jobId);
    else this.selected.add(jobId);
  }

  private syncState(focus: boolean): void {
    this.list.querySelectorAll<HTMLElement>('[role=option]').forEach((item, index) => {
      const jobId = this.order[index];
      item.setAttribute('aria-selected', String(jobId !== undefined && this.selected.has(jobId)));
      item.tabIndex = index === this.focusIndex ? 0 : -1;
      if (focus && index === this.focusIndex) item.focus();
    });
  }

  private onKeyDown(event: KeyboardEvent): void {
    const last = this.order.length - 1;
    if (last < 0) return;
    const move = (target: number): void => {
      this.focusIndex = Math.max(0, Math.min(last, target));
      if (event.shiftKey) {
        this.selectRange(this.focusIndex);
      } else {
        this.selected.clear();
        const jobId = this.order[this.focusIndex];
        if (jobId !== undefined) this.selected.add(jobId);
        this.anchor = this.focusIndex;
      }
      this.syncState(true);
    };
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
      case ' ': {
        const jobId = this.order[this.focusIndex];
        if (jobId !== undefined) this.toggle(jobId);
        this.anchor = this.focusIndex;
        this.syncState(false);
        break;
      }
      case 'a':
      case 'A':
        if (!(event.ctrlKey || event.metaKey)) return;
        this.selected.clear();
        for (const id of this.order) this.selected.add(id);
        this.syncState(false);
        break;
      case 'Escape':
        this.selected.clear();
        this.syncState(false);
        break;
      case 'Delete':
        this.control('cancel');
        break;
      default:
        return;
    }
    event.preventDefault();
  }
}
