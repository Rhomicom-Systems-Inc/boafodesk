import type { NetToolEvent, NetToolJob, TracerouteHop } from '@boafodesk/contracts';
import { el, field } from '../dom';
import { checkTarget, type Checked } from './input';
import { familySelect, familyValue, onEdit, textInput, textTable } from './controls';
import { ToolPage, type PageEnv } from './page';
import type { NetToolsTabState } from './state';
import { formatMs } from './stats';

export class TraceroutePage extends ToolPage {
  private readonly target: HTMLInputElement;
  private readonly family: HTMLSelectElement;
  private readonly hops = new Map<number, TracerouteHop>();
  private readonly names = new Map<string, string>();
  private resolved: string | null = null;

  constructor(env: PageEnv, state: NetToolsTabState['traceroute']) {
    super(env, 'traceroute');
    const { t } = this;
    this.target = textInput(state.target);
    this.family = familySelect(t, state.family);
    for (const control of [this.target, this.family]) onEdit(control, env.changed);
    this.mount([field(t('nt.target'), this.target), field(t('nt.familyLabel'), this.family)]);
  }

  inputs(): NetToolsTabState['traceroute'] {
    return { target: this.target.value, family: familyValue(this.family) };
  }

  focus(): void {
    this.target.focus();
  }

  protected buildJob(): Checked<NetToolJob> {
    const target = checkTarget(this.target.value);
    if (!target.ok) return target;
    return {
      ok: true,
      value: { tool: 'traceroute', target: target.value, family: familyValue(this.family) },
    };
  }

  protected resetResults(): void {
    this.hops.clear();
    this.names.clear();
    this.resolved = null;
    this.renderResults();
  }

  protected onEvent(event: NetToolEvent): void {
    if (event.type === 'resolved') this.resolved = event.address;
    if (event.type === 'hop') this.hops.set(event.hop.hop, event.hop);
    if (event.type === 'name') this.names.set(event.address, event.name);
    this.renderResults();
  }

  /** One row of cells per hop: number, addresses, names, probe times. */
  private rows(): string[][] {
    const { t } = this;
    return [...this.hops.values()]
      .sort((a, b) => a.hop - b.hop)
      .map((hop) => [
        String(hop.hop),
        hop.addresses.length === 0 ? '*' : hop.addresses.join(', '),
        hop.addresses
          .map((address) => this.names.get(address))
          .filter((name): name is string => name !== undefined)
          .join(', '),
        hop.rttMs.map((rtt) => (rtt === null ? '*' : t('nt.ms', { ms: formatMs(rtt) }))).join('  '),
      ]);
  }

  private renderResults(): void {
    const { t } = this;
    if (this.hops.size === 0 && this.resolved === null) {
      this.results.replaceChildren();
      return;
    }
    const children: HTMLElement[] = [];
    if (this.resolved !== null) {
      children.push(el('p', {}, t('nt.resolved', { address: this.resolved })));
    }
    children.push(
      textTable(
        t('nt.page.traceroute'),
        [t('nt.hop'), t('nt.address'), t('nt.name'), t('nt.times')],
        this.rows(),
      ),
    );
    this.results.replaceChildren(...children);
  }

  protected resultsText(): string {
    if (this.hops.size === 0) return '';
    return this.rows()
      .map((row) => row.filter((cell) => cell !== '').join('  '))
      .join('\n');
  }
}
