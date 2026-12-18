import type { BoafodeskApi, NetToolEvent, NetToolJob } from '@boafodesk/contracts';
import { button, el, errorMessage, type Translate } from '../dom';
import type { Checked } from './input';
import type { NetToolsPage } from './state';

export interface PageEnv {
  readonly t: Translate;
  readonly api: BoafodeskApi;
  /** Tells the tab that an input changed, so its state is saved again. */
  readonly changed: () => void;
}

/** What the tab needs from a page. */
export interface PageView {
  readonly id: NetToolsPage;
  readonly root: HTMLElement;
  focus(): void;
  /** Ends the page's run, if it has one. Resolves when main has been told. */
  cancel(): Promise<void>;
  dispose(): void;
}

/**
 * The parts every page shares: a heading, a form with a start button, a line
 * for errors and one for status, a results area and a Copy results button.
 * Subclasses build their fields and call mount() last.
 */
export abstract class Page implements PageView {
  readonly root: HTMLElement;
  protected readonly t: Translate;
  protected readonly api: BoafodeskApi;
  protected readonly form = el('form', { class: 'kd-nettools-form' });
  protected readonly runButton: HTMLButtonElement;
  protected readonly copyButton: HTMLButtonElement;
  protected readonly errorLine = el('p', { class: 'kd-netscan-error', role: 'alert' });
  protected readonly statusLine = el('p', { class: 'kd-netscan-muted', 'aria-live': 'polite' });
  protected readonly noteLine = el('p', { class: 'kd-netscan-warn' });
  protected readonly results = el('div', { class: 'kd-nettools-results' });
  private readonly startLabel: string;

  protected constructor(
    protected readonly env: PageEnv,
    readonly id: NetToolsPage,
  ) {
    this.t = env.t;
    this.api = env.api;
    this.startLabel = this.t(`nt.start.${id}`);
    this.runButton = button(this.startLabel, () => undefined, 'kd-btn-primary kd-netscan-primary');
    this.runButton.type = 'submit';
    this.copyButton = button(this.t('nt.copy'), () => void this.copy());
    this.copyButton.disabled = true;
    this.root = el('section', { class: 'kd-nettools-page', 'data-page': id });
    this.form.addEventListener('submit', (event) => {
      event.preventDefault();
      this.submit();
    });
  }

  /** Puts the page together. `fields` are the labelled controls, `hints` the text under them. */
  protected mount(fields: HTMLElement[], hints: HTMLElement[] = []): void {
    this.form.append(
      el('div', { class: 'kd-netscan-controls' }, ...fields, this.runButton, this.copyButton),
      ...hints,
      this.noteLine,
      this.errorLine,
      this.statusLine,
    );
    this.root.append(el('h3', {}, this.t(`nt.page.${this.id}`)), this.form, this.results);
  }

  /** Runs on the start button and on Enter in a field. */
  protected abstract submit(): void;

  /** The results as plain text, or '' when there are none. */
  protected abstract resultsText(): string;

  abstract focus(): void;

  async cancel(): Promise<void> {
    // Pages without a run have nothing to end.
  }

  dispose(): void {
    this.root.remove();
  }

  /** Enables or disables Copy results by whether there is anything to copy. */
  protected updateCopy(): void {
    this.copyButton.disabled = this.resultsText() === '';
  }

  /** Shows a note in place of the form's use, e.g. that the tool is not available here. */
  setNote(message: string | null): void {
    this.noteLine.textContent = message ?? '';
  }

  private async copy(): Promise<void> {
    const text = this.resultsText();
    if (text === '') return;
    try {
      await this.api.invoke('clipboard:writeText', { text });
      this.statusLine.textContent = this.t('nt.copied');
    } catch (error) {
      this.errorLine.textContent = this.t('nt.copyFailed', { message: errorMessage(error) });
    }
  }
}

/**
 * A page that runs a tool in scan-host. The run id is made here, the page
 * listens for its events before it asks main to start, and Stop ends it.
 * One run at a time per page. Pages run independently of each other.
 */
export abstract class ToolPage extends Page {
  private runId: string | null = null;
  private unsubscribe: (() => void) | null = null;
  private stopping = false;
  private blocked = false;

  /** The job for the current inputs, or the key of the message that says what is wrong. */
  protected abstract buildJob(): Checked<NetToolJob>;
  /** Clears the results of the previous run. */
  protected abstract resetResults(): void;
  /** Takes one event that is not "finished". */
  protected abstract onEvent(event: NetToolEvent): void;

  isRunning(): boolean {
    return this.runId !== null;
  }

  /** Turns the page off, for a tool this computer does not have. */
  setBlocked(blocked: boolean): void {
    this.blocked = blocked;
    this.updateButton();
  }

  protected submit(): void {
    if (this.runId === null && !this.blocked) void this.start();
  }

  protected updateButton(): void {
    const running = this.runId !== null;
    this.runButton.textContent = running ? this.t('nt.stop') : this.t(`nt.start.${this.id}`);
    this.runButton.type = running ? 'button' : 'submit';
    this.runButton.classList.toggle('kd-btn-primary', !running);
    this.runButton.disabled = this.blocked || this.stopping;
  }

  protected override mount(fields: HTMLElement[], hints: HTMLElement[] = []): void {
    super.mount(fields, hints);
    this.runButton.addEventListener('click', () => {
      if (this.runId !== null) void this.stop();
    });
  }

  private async start(): Promise<void> {
    const job = this.buildJob();
    if (!job.ok) {
      this.errorLine.textContent = this.t(job.error);
      return;
    }
    this.errorLine.textContent = '';
    this.statusLine.textContent = this.t('nt.status.running');
    this.resetResults();
    this.updateCopy();

    const runId = crypto.randomUUID();
    this.runId = runId;
    this.stopping = false;
    this.updateButton();
    // Listen first, so no event of the run can arrive before the page knows its id.
    this.unsubscribe = this.api.on('nettools:event', (payload) => {
      if (payload.runId === runId) this.handle(payload.event);
    });
    try {
      await this.api.invoke('nettools:start', { runId, job: job.value });
    } catch (error) {
      if (this.runId !== runId) return;
      this.endRun();
      this.statusLine.textContent = '';
      this.errorLine.textContent = this.t('nt.error.startFailed', { message: errorMessage(error) });
    }
  }

  private handle(event: NetToolEvent): void {
    if (event.type !== 'finished') {
      this.onEvent(event);
      this.updateCopy();
      return;
    }
    this.endRun();
    if (event.outcome === 'error') {
      this.statusLine.textContent = '';
      this.errorLine.textContent = event.message ?? this.t('nt.error.failed');
    } else {
      this.statusLine.textContent = this.t(`nt.status.${event.outcome}`);
    }
    this.updateCopy();
  }

  private endRun(): void {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.runId = null;
    this.stopping = false;
    this.updateButton();
  }

  private async stop(): Promise<void> {
    const { runId } = this;
    if (runId === null || this.stopping) return;
    this.stopping = true;
    this.updateButton();
    try {
      await this.api.invoke('nettools:cancel', { runId });
    } catch (error) {
      this.errorLine.textContent = this.t('nt.error.stopFailed', { message: errorMessage(error) });
    }
  }

  override async cancel(): Promise<void> {
    const { runId } = this;
    if (runId === null) return;
    this.endRun();
    try {
      await this.api.invoke('nettools:cancel', { runId });
    } catch {
      // The run ended on its own meanwhile, so there is nothing left to cancel.
    }
  }

  override dispose(): void {
    void this.cancel();
    super.dispose();
  }
}
