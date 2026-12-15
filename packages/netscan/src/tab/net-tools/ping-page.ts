import { PING_MAX_COUNT, type NetToolEvent, type NetToolJob } from '@boafodesk/contracts';
import { el, field } from '../dom';
import { checkTarget, parseWhole, type Checked } from './input';
import { describe, familySelect, familyValue, onEdit, textInput } from './controls';
import { pingChart } from './ping-chart';
import { ToolPage, type PageEnv } from './page';
import type { NetToolsTabState } from './state';
import {
  addPingSample,
  emptyPingTotals,
  formatMs,
  pingStats,
  recentSamples,
  type PingStats,
} from './stats';

/** The text under the chart and the text alternative of the chart. */
export function pingSummary(
  t: (key: string, values?: Record<string, string | number>) => string,
  stats: PingStats,
): string {
  const ms = (value: number | null): string =>
    value === null ? t('nt.none') : t('nt.ms', { ms: formatMs(value) });
  return t('nt.ping.stats', {
    sent: stats.sent,
    received: stats.received,
    loss: stats.lossPercent.toFixed(stats.lossPercent % 1 === 0 ? 0 : 1),
    min: ms(stats.minMs),
    avg: ms(stats.avgMs),
    max: ms(stats.maxMs),
  });
}

export class PingPage extends ToolPage {
  private readonly target: HTMLInputElement;
  private readonly family: HTMLSelectElement;
  private readonly count: HTMLInputElement;
  private readonly continuous = el('input', { type: 'checkbox', class: 'kd-checkbox' });
  private totals = emptyPingTotals;
  private recent: (number | null)[] = [];
  private resolved: string | null = null;

  constructor(env: PageEnv, state: NetToolsTabState['ping']) {
    super(env, 'ping');
    const { t } = this;
    this.target = textInput(state.target);
    this.family = familySelect(t, state.family);
    this.count = textInput(String(state.count), 4);
    this.count.inputMode = 'numeric';
    this.continuous.checked = state.continuous;
    this.count.disabled = state.continuous;
    for (const control of [this.target, this.family, this.count, this.continuous]) {
      onEdit(control, () => {
        this.count.disabled = this.continuous.checked;
        env.changed();
      });
    }
    this.mount(
      [
        field(t('nt.target'), this.target),
        field(t('nt.familyLabel'), this.family),
        field(t('nt.ping.count'), this.count),
        field(t('nt.ping.continuous'), this.continuous),
      ],
      [describe(this.count, t('nt.ping.countHint'))],
    );
    this.renderResults();
  }

  inputs(): NetToolsTabState['ping'] {
    return {
      target: this.target.value,
      family: familyValue(this.family),
      count: parseWhole(this.count.value, 1, PING_MAX_COUNT) ?? 4,
      continuous: this.continuous.checked,
    };
  }

  focus(): void {
    this.target.focus();
  }

  protected buildJob(): Checked<NetToolJob> {
    const target = checkTarget(this.target.value);
    if (!target.ok) return target;
    let count: number | null = null;
    if (!this.continuous.checked) {
      count = parseWhole(this.count.value, 1, PING_MAX_COUNT);
      if (count === null) return { ok: false, error: 'nt.error.countInvalid' };
    }
    return {
      ok: true,
      value: { tool: 'ping', target: target.value, family: familyValue(this.family), count },
    };
  }

  protected resetResults(): void {
    this.totals = emptyPingTotals;
    this.recent = [];
    this.resolved = null;
    this.renderResults();
  }

  protected onEvent(event: NetToolEvent): void {
    if (event.type === 'resolved') this.resolved = event.address;
    if (event.type === 'ping') {
      this.totals = addPingSample(this.totals, event.rttMs);
      this.recent = recentSamples(this.recent, event.rttMs);
    }
    this.renderResults();
  }

  private renderResults(): void {
    const { t } = this;
    if (this.totals.sent === 0 && this.resolved === null) {
      this.results.replaceChildren();
      return;
    }
    const summary = pingSummary(t, pingStats(this.totals));
    this.results.replaceChildren(
      ...(this.resolved === null
        ? []
        : [el('p', { class: 'kd-netscan-ip' }, t('nt.resolved', { address: this.resolved }))]),
      pingChart(this.recent, summary),
      el('p', { class: 'kd-nettools-stats', 'aria-live': 'off' }, summary),
    );
  }

  protected resultsText(): string {
    if (this.totals.sent === 0) return '';
    const lines = this.resolved === null ? [] : [this.t('nt.resolved', { address: this.resolved })];
    lines.push(pingSummary(this.t, pingStats(this.totals)));
    return lines.join('\n');
  }
}
