import {
  DNS_RECORD_TYPES,
  dnsRecordTypeSchema,
  type DnsResult,
  type NetToolEvent,
  type NetToolJob,
} from '@boafodesk/contracts';
import { el, field, setOptions } from '../dom';
import { checkDnsName, checkServer, type Checked } from './input';
import { describe, onEdit, pairTable, textInput } from './controls';
import { ToolPage, type PageEnv } from './page';
import type { NetToolsTabState } from './state';
import { formatMs } from './stats';

export class DnsPage extends ToolPage {
  private readonly name: HTMLInputElement;
  private readonly type = el('select', { class: 'kd-select' });
  private readonly server: HTMLInputElement;
  private answers: DnsResult[] = [];

  constructor(env: PageEnv, state: NetToolsTabState['dns']) {
    super(env, 'dns');
    const { t } = this;
    this.name = textInput(state.name);
    this.server = textInput(state.server, 100);
    setOptions(
      this.type,
      DNS_RECORD_TYPES.map((type) => ({ value: type, label: type })),
      state.type,
    );
    for (const control of [this.name, this.type, this.server]) onEdit(control, env.changed);
    this.mount(
      [
        field(t('nt.dns.name'), this.name),
        field(t('nt.dns.type'), this.type),
        field(t('nt.dns.server'), this.server),
      ],
      [describe(this.server, t('nt.dns.serverHint'))],
    );
  }

  inputs(): NetToolsTabState['dns'] {
    return {
      name: this.name.value,
      type: dnsRecordTypeSchema.catch('A').parse(this.type.value),
      server: this.server.value,
    };
  }

  focus(): void {
    this.name.focus();
  }

  protected buildJob(): Checked<NetToolJob> {
    const name = checkDnsName(this.name.value);
    if (!name.ok) return name;
    const server = checkServer(this.server.value);
    if (!server.ok) return server;
    return {
      ok: true,
      value: {
        tool: 'dns',
        name: name.value,
        type: dnsRecordTypeSchema.catch('A').parse(this.type.value),
        server: server.value,
      },
    };
  }

  protected resetResults(): void {
    this.answers = [];
    this.renderResults();
  }

  protected onEvent(event: NetToolEvent): void {
    if (event.type !== 'dns') return;
    this.answers.push(event.result);
    this.renderResults();
  }

  private summary(result: DnsResult): [string, string][] {
    const { t } = this;
    return [
      [t('nt.dns.askedServer'), result.server],
      [t('nt.dns.askedName'), result.name],
      [t('nt.dns.time'), t('nt.ms', { ms: formatMs(result.elapsedMs) })],
      [t('nt.dns.status'), t(`nt.dns.status.${result.status}`)],
    ];
  }

  private renderResults(): void {
    const { t } = this;
    this.results.replaceChildren(
      ...this.answers.flatMap((result) => [
        pairTable(t('nt.page.dns'), this.summary(result)),
        result.records.length === 0
          ? el('p', { class: 'kd-netscan-muted' }, t('nt.dns.noRecords'))
          : el(
              'ul',
              { class: 'kd-nettools-records', 'aria-label': t('nt.dns.records') },
              ...result.records.map((record) => el('li', {}, record)),
            ),
      ]),
    );
  }

  protected resultsText(): string {
    return this.answers
      .map((result) =>
        [
          ...this.summary(result).map(([name, value]) => `${name}: ${value}`),
          ...result.records,
        ].join('\n'),
      )
      .join('\n\n');
  }
}
