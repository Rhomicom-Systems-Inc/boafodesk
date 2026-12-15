import type { NetToolEvent, NetToolJob, TlsCertificate, TlsResult } from '@boafodesk/contracts';
import { el, field } from '../dom';
import { checkServerName, checkTarget, isIpAddress, parseWhole, type Checked } from './input';
import { describe, familySelect, familyValue, onEdit, pairTable, textInput } from './controls';
import { ToolPage, type PageEnv } from './page';
import type { NetToolsTabState } from './state';

export class TlsPage extends ToolPage {
  private readonly target: HTMLInputElement;
  private readonly family: HTMLSelectElement;
  private readonly port: HTMLInputElement;
  private readonly serverName: HTMLInputElement;
  private answer: TlsResult | null = null;

  constructor(env: PageEnv, state: NetToolsTabState['tls']) {
    super(env, 'tls');
    const { t } = this;
    this.target = textInput(state.target);
    this.family = familySelect(t, state.family);
    this.port = textInput(String(state.port), 5);
    this.port.inputMode = 'numeric';
    this.serverName = textInput(state.serverName);
    for (const control of [this.target, this.family, this.port, this.serverName]) {
      onEdit(control, env.changed);
    }
    this.mount(
      [
        field(t('nt.target'), this.target),
        field(t('nt.familyLabel'), this.family),
        field(t('nt.tls.port'), this.port),
        field(t('nt.tls.serverName'), this.serverName),
      ],
      [
        describe(this.serverName, t('nt.tls.serverNameHint')),
        el('p', { class: 'kd-netscan-muted' }, t('nt.tls.trustNote')),
      ],
    );
  }

  inputs(): NetToolsTabState['tls'] {
    return {
      target: this.target.value,
      family: familyValue(this.family),
      port: parseWhole(this.port.value, 1, 65535) ?? 443,
      serverName: this.serverName.value,
    };
  }

  focus(): void {
    this.target.focus();
  }

  protected buildJob(): Checked<NetToolJob> {
    const target = checkTarget(this.target.value);
    if (!target.ok) return target;
    const port = parseWhole(this.port.value, 1, 65535);
    if (port === null) return { ok: false, error: 'nt.error.portInvalid' };
    const serverName = checkServerName(this.serverName.value);
    if (!serverName.ok) return serverName;
    return {
      ok: true,
      value: {
        tool: 'tls',
        target: target.value,
        family: familyValue(this.family),
        port,
        // The name is only used with an address. A host name is its own SNI name.
        serverName: isIpAddress(target.value) ? serverName.value : null,
      },
    };
  }

  protected resetResults(): void {
    this.answer = null;
    this.renderResults();
  }

  protected onEvent(event: NetToolEvent): void {
    if (event.type !== 'tls') return;
    this.answer = event.result;
    this.renderResults();
  }

  private yesNo(value: boolean): string {
    return this.t(value ? 'nt.yes' : 'nt.no');
  }

  private overview(result: TlsResult): [string, string][] {
    const { t } = this;
    const trust =
      result.trustError === null
        ? this.yesNo(result.trusted)
        : t('nt.tls.trustedWithError', {
            answer: this.yesNo(result.trusted),
            error: result.trustError,
          });
    const days = result.expired
      ? t('nt.tls.expired', { days: Math.abs(result.daysToExpiry) })
      : t('nt.tls.daysLeft', { days: result.daysToExpiry });
    return [
      [t('nt.tls.trusted'), trust],
      [t('nt.tls.nameMatches'), this.yesNo(result.nameMatches)],
      [t('nt.tls.expiry'), days],
      [t('nt.tls.serverNameSent'), result.serverName ?? t('nt.none')],
      [t('nt.tls.protocol'), result.protocol ?? t('nt.none')],
      [t('nt.tls.cipher'), result.cipher ?? t('nt.none')],
    ];
  }

  private certificate(cert: TlsCertificate): [string, string][] {
    const { t } = this;
    return [
      [t('nt.tls.subject'), cert.subject],
      [t('nt.tls.issuer'), cert.issuer],
      [t('nt.tls.altNames'), cert.altNames.length === 0 ? t('nt.none') : cert.altNames.join(', ')],
      [t('nt.tls.validFrom'), cert.validFrom],
      [t('nt.tls.validTo'), cert.validTo],
      [t('nt.tls.serial'), cert.serialNumber],
      [t('nt.tls.fingerprint'), cert.fingerprint256],
    ];
  }

  private renderResults(): void {
    const { t } = this;
    const result = this.answer;
    if (result === null) {
      this.results.replaceChildren();
      return;
    }
    this.results.replaceChildren(
      pairTable(t('nt.page.tls'), this.overview(result)),
      el('h4', {}, t('nt.tls.chain')),
      ...result.chain.flatMap((cert, index) => [
        el('h5', {}, t('nt.tls.certificate', { number: index + 1 })),
        pairTable(t('nt.tls.certificate', { number: index + 1 }), this.certificate(cert)),
      ]),
    );
  }

  protected resultsText(): string {
    const result = this.answer;
    if (result === null) return '';
    const lines = this.overview(result).map(([name, value]) => `${name}: ${value}`);
    result.chain.forEach((cert, index) => {
      lines.push('', this.t('nt.tls.certificate', { number: index + 1 }));
      lines.push(...this.certificate(cert).map(([name, value]) => `${name}: ${value}`));
    });
    return lines.join('\n');
  }
}
