import type { EventPayload, BoafodeskApi, QueueAction, TransferJob } from '@boafodesk/contracts';
import { formatSize, remoteBaseName } from '../paths';
import { button, el, errorText, type Translate } from './dom';

const FINISHED = new Set<TransferJob['state']>(['done', 'error', 'cancelled']);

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
  private readonly jobs = new Map<string, TransferJob>();
  private readonly selected = new Set<string>();
  private order: string[] = [];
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
    const actions = el(
      'div',
      { class: 'kd-sftp-row', role: 'toolbar', 'aria-label': t('queueActions') },
      el('h2', { class: 'kd-transfer-heading' }, t('queueLabel')),
      this.summary,
      button(t('pause'), () => this.control('pause')),
      button(t('resume'), () => this.control('resume')),
      button(t('retry'), () => this.control('retry')),
      button(t('cancelJobs'), () => this.control('cancel')),
      button(t('removeFinished'), () => this.control('remove', false)),
    );
    this.element = el(
      'section',
      { class: 'kd-transfer-queue', 'aria-label': t('queueLabel') },
      actions,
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
    this.list.replaceChildren(
      ...this.order.flatMap((jobId, index) => {
        const job = this.jobs.get(jobId);
        return job ? [this.jobElement(job, index)] : [];
      }),
    );
    this.list.tabIndex = this.order.length === 0 ? 0 : -1;
    const active = [...this.jobs.values()].filter((job) => !FINISHED.has(job.state)).length;
    this.summary.textContent =
      this.jobs.size === 0
        ? this.t('queueEmpty')
        : this.t('queueSummary', { active, total: this.jobs.size });
    if (hadFocus) this.itemAt(this.focusIndex)?.focus();
  }

  private jobElement(job: TransferJob, index: number): HTMLLIElement {
    const file = remoteBaseName(job.remotePath);
    const direction = this.t(job.direction === 'upload' ? 'upload' : 'download');
    const state = this.t(`job.${job.state}`);
    const total = job.bytesTotal;
    // The text after the bar says the same, so the bar is hidden from screen readers.
    const progress = el('progress', { max: String(total ?? 1), 'aria-hidden': 'true' });
    if (total !== null) progress.value = Math.min(job.bytesDone, total);
    else progress.removeAttribute('value');
    const done =
      total === null
        ? formatSize(job.bytesDone)
        : `${formatSize(job.bytesDone)} / ${formatSize(total)}`;
    const rate =
      job.state === 'running' && job.rate > 0 ? this.t('rate', { rate: formatSize(job.rate) }) : '';
    const item = el(
      'li',
      {
        role: 'option',
        class: `kd-sftp-item kd-transfer-job kd-transfer-job-${job.state}`,
        'aria-selected': String(this.selected.has(job.jobId)),
        tabindex: index === this.focusIndex ? '0' : '-1',
      },
      // The row's text is its accessible name, so what is read matches what is shown.
      el('span', { class: 'kd-sftp-name kd-transfer-job-file', title: job.remotePath }, file),
      el('span', { class: 'kd-transfer-job-direction' }, direction),
      el('span', { class: 'kd-transfer-job-server' }, job.server),
      progress,
      el('span', { class: 'kd-sftp-size' }, done),
      ...(rate !== '' ? [el('span', { class: 'kd-sftp-size' }, rate)] : []),
      el('span', { class: 'kd-transfer-job-state' }, state),
    );
    if (job.error) item.append(el('span', { class: 'kd-sftp-error' }, job.error));
    item.addEventListener('click', (event) => {
      this.focusIndex = index;
      if (event.ctrlKey || event.metaKey) this.toggle(job.jobId);
      else {
        this.selected.clear();
        this.selected.add(job.jobId);
      }
      this.syncState(true);
    });
    return item;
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
      if (!event.shiftKey) this.selected.clear();
      const jobId = this.order[this.focusIndex];
      if (jobId !== undefined) this.selected.add(jobId);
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
        this.syncState(false);
        break;
      }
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
