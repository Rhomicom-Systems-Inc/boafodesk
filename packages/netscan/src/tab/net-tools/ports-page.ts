import type { NetToolEvent, NetToolJob, PortCheckResult } from '@boafodesk/contracts';
import { el, field } from '../dom';
import { checkPorts, checkTarget, type Checked } from './input';
import { describe, familySelect, familyValue, onEdit, textInput, textTable } from './controls';
import { ToolPage, type PageEnv } from './page';
import type { NetToolsTabState } from './state';
import { formatMs } from './stats';

export class PortsPage extends ToolPage {
  private readonly target: HTMLInputElement;
  private readonly family: HTMLSelectElement;
  private readonly ports: HTMLInputElement;
  private readonly portsHint = el('p', { class: 'kd-netscan-muted', 'aria-live': 'polite' });
  private found = new Map<number, PortCheckResult>();

  constructor(env: PageEnv, state: NetToolsTabState['ports']) {
    super(env, 'ports');
    const { t } = this;
    this.target = textInput(state.target);
    this.family = familySelect(t, state.family);
    this.ports = textInput(state.ports, 1024);
    for (const control of [this.target, this.family, this.ports]) onEdit(control, env.changed);
    onEdit(this.ports, () => this.showPortsHint());
    this.mount(
      [
        field(t('nt.target'), this.target),
        field(t('nt.familyLabel'), this.family),
        field(t('nt.ports.list'), this.ports),
      ],
      [describe(this.ports, t('nt.ports.hint')), this.portsHint],
    );
    this.showPortsHint();
  }

  /** Tells the user at once when the port list is wrong, before they start. */
  private showPortsHint(): void {
    if (this.ports.value.trim() === '') {
      this.portsHint.textContent = '';
      return;
    }
    const checked = checkPorts(this.ports.value);
    this.portsHint.textContent = checked.ok
      ? this.t('nt.ports.count', { count: checked.value.count })
      : this.t(checked.error);
  }

  inputs(): NetToolsTabState['ports'] {
    return {
      target: this.target.value,
      family: familyValue(this.family),
      ports: this.ports.value,
    };
  }

  focus(): void {
    this.target.focus();
  }

  protected buildJob(): Checked<NetToolJob> {
    const target = checkTarget(this.target.value);
    if (!target.ok) return target;
    const ports = checkPorts(this.ports.value);
    if (!ports.ok) return { ok: false, error: ports.error };
    return {
      ok: true,
      value: {
        tool: 'ports',
        target: target.value,
        family: familyValue(this.family),
        ports: ports.value.text,
      },
    };
  }

  protected resetResults(): void {
    this.found = new Map();
    this.renderResults();
  }

  protected onEvent(event: NetToolEvent): void {
    if (event.type !== 'port') return;
    this.found.set(event.result.port, event.result);
    this.renderResults();
  }

  private rows(): string[][] {
    const { t } = this;
    return [...this.found.values()]
      .sort((a, b) => a.port - b.port)
      .map((result) => [
        String(result.port),
        t(`nt.ports.state.${result.state}`),
        result.state === 'error'
          ? (result.code ?? t('nt.none'))
          : result.ms === null
            ? t('nt.none')
            : t('nt.ms', { ms: formatMs(result.ms) }),
      ]);
  }

  private renderResults(): void {
    const { t } = this;
    if (this.found.size === 0) {
      this.results.replaceChildren();
      return;
    }
    this.results.replaceChildren(
      textTable(
        t('nt.page.ports'),
        [t('nt.ports.port'), t('nt.ports.state'), t('nt.ports.detail')],
        this.rows(),
      ),
    );
  }

  protected resultsText(): string {
    return this.rows()
      .map((row) => row.join('  '))
      .join('\n');
  }
}
