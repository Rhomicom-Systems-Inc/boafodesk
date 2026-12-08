import type { BoafodeskApi, MeteredMode, SpeedNetwork } from '@boafodesk/contracts';
import { showDialog } from './dialog';
import { button, el, field, setOptions, type Translate } from './dom';
import { networkLabel } from './format';

export interface NetworkPanelDeps {
  readonly api: BoafodeskApi;
  readonly t: Translate;
  /** Where merge confirmations are shown. */
  readonly dialogHost: HTMLElement;
  /** Called after a rename or metered change, so lists can refresh. */
  readonly onChanged: () => void;
  /** Called after a merge. */
  readonly onMerged: (from: string, into: string) => void;
}

/** Rename, reset name, metered mode and merge for the selected network. */
export class NetworkPanel {
  readonly element: HTMLElement;
  private readonly body: HTMLElement;
  private signature = '';

  constructor(private readonly deps: NetworkPanelDeps) {
    this.body = el('div', { class: 'kd-speed-network-body' });
    this.element = el(
      'section',
      { class: 'kd-speed-section', 'aria-labelledby': 'kd-speed-network-heading' },
      el('h3', { id: 'kd-speed-network-heading' }, deps.t('networkPanelHeading')),
      this.body,
    );
  }

  /** Shows the controls for `selected`, or a hint when it is null. Skips work when nothing changed. */
  update(selected: SpeedNetwork | null, networks: readonly SpeedNetwork[]): void {
    const others = networks.filter((network) => network.id !== selected?.id);
    const signature = JSON.stringify([
      selected,
      others.map((network) => [network.id, network.name, network.detectedLabel, network.kind]),
    ]);
    if (signature === this.signature) return;
    this.signature = signature;
    if (selected === null) {
      this.body.replaceChildren(
        el('p', { class: 'kd-speed-muted' }, this.deps.t('networkPanelHint')),
      );
      return;
    }
    this.body.replaceChildren(
      this.renameRow(selected),
      this.meteredRow(selected),
      this.mergeRow(selected, others),
    );
  }

  private message(text: string): HTMLElement {
    return el('p', { class: 'kd-speed-error', role: 'alert' }, text);
  }

  private renameRow(network: SpeedNetwork): HTMLElement {
    const { t } = this.deps;
    const input = el('input', { type: 'text', maxlength: '128' });
    input.value = networkLabel(network, t);
    const status = el('div', { class: 'kd-speed-row-status' });
    const save = button(t('networkSave'), () => {
      const name = input.value.trim();
      if (name === '') {
        status.replaceChildren(this.message(t('networkNameEmpty')));
        return;
      }
      void this.saveChange(status, { id: network.id, name }, t('networkRenameFailed'));
    });
    const reset = button(t('networkReset'), () => {
      void this.saveChange(status, { id: network.id, name: null }, t('networkRenameFailed'));
    });
    reset.disabled = network.name === null;
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') save.click();
    });
    return el(
      'div',
      { class: 'kd-speed-row' },
      field(t('networkName'), input),
      save,
      reset,
      status,
    );
  }

  private meteredRow(network: SpeedNetwork): HTMLElement {
    const { t } = this.deps;
    const select = el('select', {});
    const modes: MeteredMode[] = ['auto', 'yes', 'no'];
    setOptions(
      select,
      modes.map((mode) => ({ value: mode, label: t(`metered.${mode}`) })),
      network.metered,
    );
    const detected =
      network.detectedMetered === null ? 'unknown' : network.detectedMetered ? 'yes' : 'no';
    const status = el('div', { class: 'kd-speed-row-status' });
    select.addEventListener('change', () => {
      void this.saveChange(
        status,
        { id: network.id, metered: select.value as MeteredMode },
        t('meteredFailed'),
      );
    });
    const detectedLine = el(
      'p',
      { class: 'kd-speed-muted kd-speed-row-status' },
      t('meteredDetected', { value: t(`detected.${detected}`) }),
    );
    return el(
      'div',
      { class: 'kd-speed-row' },
      field(t('meteredLabel'), select),
      detectedLine,
      status,
    );
  }

  private mergeRow(network: SpeedNetwork, others: readonly SpeedNetwork[]): HTMLElement {
    const { t, api } = this.deps;
    if (others.length === 0) return el('p', { class: 'kd-speed-muted' }, t('mergeNone'));
    const select = el('select', {});
    setOptions(
      select,
      [
        { value: '', label: t('mergeChoose') },
        ...others.map((other) => ({ value: other.id, label: networkLabel(other, t) })),
      ],
      '',
    );
    const status = el('div', { class: 'kd-speed-row-status' });
    const merge = button(t('mergeButton'), () => {
      const target = others.find((other) => other.id === select.value);
      if (!target) {
        select.focus();
        return;
      }
      const from = networkLabel(network, t);
      const into = networkLabel(target, t);
      void (async () => {
        const confirmed = await showDialog(this.deps.dialogHost, {
          title: t('mergeTitle', { from, into }),
          paragraphs: [t('mergeDetail', { from, into })],
          confirmLabel: t('mergeConfirm'),
          cancelLabel: t('cancel'),
          focus: 'cancel',
        });
        if (!confirmed) return;
        try {
          await api.invoke('speed:networks:merge', { from: network.id, into: target.id });
          this.deps.onMerged(network.id, target.id);
        } catch {
          status.replaceChildren(this.message(t('mergeFailed')));
        }
      })();
    });
    return el('div', { class: 'kd-speed-row' }, field(t('mergeLabel'), select), merge, status);
  }

  private async saveChange(
    status: HTMLElement,
    request: { id: string; name?: string | null; metered?: MeteredMode },
    failure: string,
  ): Promise<void> {
    try {
      await this.deps.api.invoke('speed:networks:update', request);
      status.replaceChildren();
      this.signature = '';
      this.deps.onChanged();
    } catch {
      status.replaceChildren(this.message(failure));
    }
  }
}
