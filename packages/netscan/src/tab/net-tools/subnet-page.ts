import { el, field } from '../dom';
import {
  calculateSubnet,
  splitSubnet,
  type SubnetInfo,
  type SubnetSplit,
} from '../../shared/subnet-calc';
import { describe, onEdit, pairTable, textInput } from './controls';
import { parseWhole } from './input';
import { Page, type PageEnv } from './page';
import type { NetToolsTabState } from './state';

/** The subnet calculator. Plain code, no run and no IPC. */
export class SubnetPage extends Page {
  private readonly input: HTMLInputElement;
  private readonly split: HTMLInputElement;
  private info: SubnetInfo | null = null;
  private splitResult: SubnetSplit | null = null;
  private splitPrefix = 0;

  constructor(env: PageEnv, state: NetToolsTabState['subnet']) {
    super(env, 'subnet');
    const { t } = this;
    this.input = textInput(state.input);
    this.split = textInput(state.split, 3);
    this.split.inputMode = 'numeric';
    for (const control of [this.input, this.split]) onEdit(control, env.changed);
    this.mount(
      [field(t('nt.subnet.input'), this.input), field(t('nt.subnet.split'), this.split)],
      [describe(this.input, t('nt.subnet.hint')), describe(this.split, t('nt.subnet.splitHint'))],
    );
  }

  inputs(): NetToolsTabState['subnet'] {
    return { input: this.input.value, split: this.split.value };
  }

  focus(): void {
    this.input.focus();
  }

  protected submit(): void {
    this.errorLine.textContent = '';
    this.info = null;
    this.splitResult = null;
    const calculated = calculateSubnet(this.input.value);
    if (!calculated.ok) {
      this.errorLine.textContent = this.t(calculated.error);
    } else {
      this.info = calculated.info;
      if (this.split.value.trim() !== '') this.runSplit(calculated.info);
    }
    this.renderResults();
    this.updateCopy();
  }

  private runSplit(info: SubnetInfo): void {
    const prefix = parseWhole(this.split.value, 0, 128);
    const result = prefix === null ? null : splitSubnet(info, prefix);
    if (prefix === null || result === null || !result.ok) {
      this.errorLine.textContent = this.t(
        result !== null && !result.ok ? result.error : 'subnetError.splitRange',
      );
      return;
    }
    this.splitPrefix = prefix;
    this.splitResult = result.split;
  }

  private rows(info: SubnetInfo): [string, string][] {
    const { t } = this;
    const rows: [string, string | null][] = [
      [t('nt.subnet.family'), info.family === 4 ? 'IPv4' : 'IPv6'],
      [t('nt.subnet.address'), info.address],
      [t('nt.subnet.prefix'), `/${info.prefix}`],
      [t('nt.subnet.mask'), info.mask],
      [t('nt.subnet.wildcard'), info.wildcard],
      [t('nt.subnet.network'), `${info.network}/${info.prefix}`],
      [t('nt.subnet.broadcast'), info.broadcast],
      [t('nt.subnet.firstHost'), info.firstHost],
      [t('nt.subnet.lastHost'), info.lastHost],
      [t('nt.subnet.hostCount'), info.hostCount.toString()],
    ];
    return rows.filter((row): row is [string, string] => row[1] !== null);
  }

  private moreText(split: SubnetSplit): string | null {
    const more = split.total - BigInt(split.subnets.length);
    return more > 0n ? this.t('nt.subnet.more', { count: more.toString() }) : null;
  }

  private renderResults(): void {
    const { t } = this;
    const info = this.info;
    if (info === null) {
      this.results.replaceChildren();
      return;
    }
    const children: HTMLElement[] = [];
    if (info.normalized) {
      children.push(
        el(
          'p',
          { class: 'kd-netscan-muted' },
          t('nt.subnet.normalized', { network: info.network }),
        ),
      );
    }
    children.push(pairTable(t('nt.page.subnet'), this.rows(info)));
    if (this.splitResult !== null) {
      const split = this.splitResult;
      const more = this.moreText(split);
      children.push(
        el(
          'h4',
          {},
          t('nt.subnet.splitHeading', { count: split.total.toString(), prefix: this.splitPrefix }),
        ),
        el(
          'ul',
          { class: 'kd-nettools-records', 'aria-label': t('nt.subnet.splitList') },
          ...split.subnets.map((line) => el('li', {}, line)),
        ),
        ...(more === null ? [] : [el('p', { class: 'kd-netscan-muted' }, more)]),
      );
    }
    this.results.replaceChildren(...children);
  }

  protected resultsText(): string {
    const info = this.info;
    if (info === null) return '';
    const lines = this.rows(info).map(([name, value]) => `${name}: ${value}`);
    if (info.normalized) lines.unshift(this.t('nt.subnet.normalized', { network: info.network }));
    if (this.splitResult !== null) {
      lines.push(
        '',
        this.t('nt.subnet.splitHeading', {
          count: this.splitResult.total.toString(),
          prefix: this.splitPrefix,
        }),
        ...this.splitResult.subnets,
      );
      const more = this.moreText(this.splitResult);
      if (more !== null) lines.push(more);
    }
    return lines.join('\n');
  }
}
