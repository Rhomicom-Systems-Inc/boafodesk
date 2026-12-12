import {
  API_REQUEST_TAB_KIND,
  API_SPEC_TAB_KIND,
  type ApiSpecMedia,
  type ApiSpecOperation,
  type ApiSpecParameter,
  type ApiSpecView,
  type BoafodeskApi,
  type TabContext,
  type TabInstance,
  type TabKind,
} from '@boafodesk/contracts';
import { boafodesk, button, el, errorMessage, field, setOptions } from './dom';
import { errorText } from './errors';
import { localTargetKind } from './local-target';
import { renderSchema } from './schema-view';
import {
  createSpecTabState,
  restoreSpecTabState,
  sourceForSession,
  specTabStateSchema,
  type SpecSource,
  type SpecTabState,
} from './spec-state';
import { buildTryItTemplate, tryItMethod } from './try-it';
import '@boafodesk/ui/primitives.css';
import '../apiclient.css';

export interface SpecTabDeps {
  readonly api?: () => BoafodeskApi;
}

export function createSpecTabKind(deps: SpecTabDeps = {}): TabKind<SpecTabState> {
  return {
    id: API_SPEC_TAB_KIND,
    titleKey: 'apiclient:specTabTitle',
    stateSchema: specTabStateSchema,
    create: createSpecTabState,
    restore: restoreSpecTabState,
    render(host, state, context) {
      return new SpecTab(host, state, context, (deps.api ?? boafodesk)());
    },
  };
}

const LOCAL_LABEL = {
  loopback: 'localKindLoopback',
  private: 'localKindPrivate',
  'link-local': 'localKindLinkLocal',
} as const;

class SpecTab implements TabInstance<SpecTabState> {
  private readonly root: HTMLElement;
  private readonly t: TabContext['t'];
  private source: SpecSource | null;
  private spec: ApiSpecView | null = null;
  /** Origins the user allowed for remote references. Kept for this tab's session only. */
  private readonly allowed = new Set<string>();
  private seq = 0;
  private disposed = false;

  private readonly urlInput = el('input', {
    type: 'text',
    class: 'kd-input kd-api-input kd-api-url',
    spellcheck: 'false',
    autocomplete: 'off',
  });
  private readonly reloadButton: HTMLButtonElement;
  private readonly status = el('p', { class: 'kd-api-muted', role: 'status' });
  private readonly errorBox = el('p', { class: 'kd-api-error kd-api-wrap', role: 'alert' });
  private readonly consentBox = el('section', { class: 'kd-api-section kd-card', hidden: '' });
  private readonly content = el('div');
  private readonly serverSelect = el('select', { class: 'kd-select' });
  private readonly serverWarning = el('p', { class: 'kd-api-warn', role: 'status' });

  constructor(
    host: HTMLElement,
    state: SpecTabState,
    private readonly context: TabContext,
    private readonly api: BoafodeskApi,
  ) {
    this.t = (key, values) => context.t(`apiclient:${key}`, values);
    const { t } = this;
    this.source = state.source;
    context.setTitle(t('specTabTitle'));
    this.urlInput.setAttribute('aria-label', t('specUrlLabel'));
    if (state.source?.kind === 'url') this.urlInput.value = state.source.url;
    this.reloadButton = button(t('specReload'), () => void this.reload());
    this.reloadButton.hidden = this.source === null;
    this.serverSelect.addEventListener('change', () => this.updateServerWarning());

    const form = el(
      'form',
      { class: 'kd-api-urlbar' },
      this.urlInput,
      button(t('specOpenUrl'), () => undefined, 'kd-btn-primary'),
    );
    const submit = form.querySelector('button');
    if (submit) submit.type = 'submit';
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const url = this.urlInput.value.trim();
      if (url === '') return;
      this.allowed.clear();
      void this.load({ kind: 'url', url });
    });

    this.root = el(
      'div',
      { class: 'kd-api kd-api-spec', role: 'region', 'aria-label': t('specTabTitle') },
      el(
        'div',
        { class: 'kd-api-main' },
        el('h2', {}, t('specTabTitle')),
        el(
          'div',
          { class: 'kd-api-section kd-card' },
          el(
            'div',
            { class: 'kd-api-row' },
            button(t('specOpenFile'), () => void this.openFile()),
            this.reloadButton,
          ),
          el('label', { class: 'kd-api-label' }, t('specUrlLabel')),
          form,
          this.status,
          this.errorBox,
        ),
        this.consentBox,
        this.content,
      ),
    );
    host.append(this.root);
    if (state.start === 'file') void this.openFile();
    if (state.start === 'url') this.urlInput.focus();
  }

  serialize(): SpecTabState {
    return { source: sourceForSession(this.source), start: null };
  }

  focus(): void {
    this.urlInput.focus();
  }

  dispose(): void {
    this.disposed = true;
    this.root.remove();
  }

  // ---- Loading ----

  private async openFile(): Promise<void> {
    this.allowed.clear();
    await this.load(null);
  }

  private async reload(): Promise<void> {
    if (this.source) await this.load(this.source);
  }

  /** Loads a spec. null asks for a file in a native dialog. */
  private async load(source: SpecSource | null): Promise<void> {
    const { t } = this;
    this.seq += 1;
    const seq = this.seq;
    this.errorBox.textContent = '';
    this.consentBox.hidden = true;
    this.status.textContent = t('specLoading');
    const allowedOrigins = [...this.allowed];
    try {
      let result;
      let resolved: SpecSource;
      if (source === null || source.kind === 'file') {
        const opened = await this.api.invoke('api:spec:openFile', {
          path: source === null ? null : source.path,
          allowedOrigins,
        });
        if (this.disposed || seq !== this.seq) return;
        if (opened === null) {
          this.status.textContent = '';
          return;
        }
        resolved = { kind: 'file', path: opened.path };
        result = opened.result;
      } else {
        resolved = source;
        result = await this.api.invoke('api:spec:openUrl', { url: source.url, allowedOrigins });
        if (this.disposed || seq !== this.seq) return;
      }
      this.status.textContent = '';
      if (result.ok) {
        this.source = resolved;
        this.reloadButton.hidden = false;
        this.context.stateChanged();
        this.showSpec(result.spec, resolved);
      } else if (result.error.code === 'spec-needs-consent') {
        this.source = resolved;
        this.reloadButton.hidden = false;
        this.askConsent(result.error.origins, resolved);
      } else {
        this.errorBox.textContent = errorText(result.error, t);
      }
    } catch (error) {
      if (this.disposed || seq !== this.seq) return;
      this.status.textContent = '';
      this.errorBox.textContent = t('specLoadFailed', { message: errorMessage(error) });
    }
  }

  private askConsent(origins: readonly string[], source: SpecSource): void {
    const { t } = this;
    this.consentBox.hidden = false;
    this.consentBox.replaceChildren(
      el('h3', {}, t('consentHeading')),
      el('p', {}, t('consentBody')),
      el('ul', {}, ...origins.map((origin) => el('li', { class: 'kd-api-wrap' }, origin))),
      el(
        'div',
        { class: 'kd-api-row' },
        button(
          t('consentAllow'),
          () => {
            for (const origin of origins) this.allowed.add(origin);
            void this.load(source);
          },
          'kd-btn-primary',
        ),
        button(t('consentDecline'), () => {
          this.consentBox.hidden = true;
          this.errorBox.textContent = t('consentDeclined');
        }),
      ),
    );
  }

  // ---- Rendering ----

  private specUrl(): string | null {
    return this.source?.kind === 'url' ? this.source.url : null;
  }

  private showSpec(spec: ApiSpecView, source: SpecSource): void {
    const { t } = this;
    this.spec = spec;
    this.context.setTitle(spec.title || t('specTabTitle'));
    const parts: Node[] = [
      el(
        'section',
        { class: 'kd-api-section kd-card' },
        el('h3', {}, spec.title),
        el(
          'p',
          { class: 'kd-api-muted' },
          t('specInfo', { version: spec.apiVersion, format: t(`format.${spec.format}`) }),
        ),
        ...(spec.description ? [el('div', { class: 'kd-api-description' }, spec.description)] : []),
        ...(spec.truncated ? [el('p', { class: 'kd-api-warn' }, t('specTruncated'))] : []),
      ),
    ];
    if (spec.warnings.length > 0) {
      parts.push(
        el(
          'details',
          { class: 'kd-api-section kd-card' },
          el('summary', {}, t('specWarnings', { count: spec.warnings.length })),
          el(
            'ul',
            {},
            ...spec.warnings.map((warning) =>
              el(
                'li',
                { class: 'kd-api-wrap' },
                warning.path ? `${warning.path}: ${warning.message}` : warning.message,
              ),
            ),
          ),
        ),
      );
    }
    parts.push(this.serversSection(spec, source));
    for (const group of spec.tags) {
      parts.push(
        el(
          'section',
          { class: 'kd-api-section kd-card' },
          el('h3', {}, group.tag ?? t('specUntagged')),
          ...(group.description
            ? [el('div', { class: 'kd-api-description' }, group.description)]
            : []),
          ...group.operations.map((operation) => this.operation(operation)),
        ),
      );
    }
    this.content.replaceChildren(...parts);
    this.updateServerWarning();
  }

  private serversSection(spec: ApiSpecView, source: SpecSource): HTMLElement {
    const { t } = this;
    const specUrl = source.kind === 'url' ? source.url : null;
    setOptions(
      this.serverSelect,
      spec.servers.map((server, index) => {
        const target = this.resolveServer(server.url, specUrl);
        const kind = spec.remote ? localTargetKind(target) : null;
        const label = server.description ? `${server.url} (${server.description})` : server.url;
        return {
          value: String(index),
          label: kind ? `${label} [${t(LOCAL_LABEL[kind])}]` : label,
        };
      }),
      '0',
    );
    this.serverSelect.setAttribute('aria-label', t('serverLabel'));
    return el(
      'section',
      { class: 'kd-api-section kd-card' },
      el('h3', {}, t('serversHeading')),
      spec.servers.length > 0
        ? field(t('serverLabel'), this.serverSelect)
        : el('p', { class: 'kd-api-muted' }, t('noServers')),
      this.serverWarning,
    );
  }

  private resolveServer(server: string, specUrl: string | null): string {
    if (server.startsWith('/') && specUrl !== null) {
      try {
        return new URL(server, specUrl).href;
      } catch {
        return server;
      }
    }
    return server;
  }

  private chosenServer(): string {
    const server = this.spec?.servers[Number(this.serverSelect.value)];
    return server ? server.url : '';
  }

  private updateServerWarning(): void {
    const { t } = this;
    const target = this.resolveServer(this.chosenServer(), this.specUrl());
    const kind = this.spec?.remote ? localTargetKind(target) : null;
    this.serverWarning.textContent = kind
      ? t('serverLocalWarning', { kind: t(LOCAL_LABEL[kind]) })
      : '';
  }

  private operation(operation: ApiSpecOperation): HTMLElement {
    const { t } = this;
    const details = el(
      'details',
      { class: 'kd-api-operation', 'data-key': operation.key },
      el(
        'summary',
        { class: 'kd-api-wrap' },
        el(
          'span',
          { class: `kd-badge kd-api-method kd-api-method-${operation.method}` },
          operation.method.toUpperCase(),
        ),
        ' ',
        el('code', {}, operation.path),
        ...(operation.summary ? [' ', operation.summary] : []),
        ...(operation.deprecated
          ? [' ', el('span', { class: 'kd-badge' }, t('schemaDeprecated'))]
          : []),
      ),
    );
    let built = false;
    details.addEventListener('toggle', () => {
      if (!details.open || built) return;
      built = true;
      details.append(this.operationBody(operation));
    });
    return details;
  }

  private operationBody(operation: ApiSpecOperation): HTMLElement {
    const { t } = this;
    const body = el('div', { class: 'kd-api-operation-body' });
    if (operation.description) {
      body.append(el('div', { class: 'kd-api-description' }, operation.description));
    }
    if (operation.security.length > 0) {
      body.append(
        el(
          'p',
          { class: 'kd-api-muted' },
          t('opSecurity', { names: operation.security.join(', ') }),
        ),
      );
    }
    if (operation.parameters.length > 0) {
      body.append(
        el('h4', {}, t('opParameters')),
        el(
          'table',
          { class: 'kd-api-table' },
          ...operation.parameters.map((parameter) => this.parameterRow(parameter)),
        ),
      );
    }
    if (operation.requestBody) {
      body.append(
        el('h4', {}, t('opRequestBody')),
        ...(operation.requestBody.description
          ? [el('div', { class: 'kd-api-description' }, operation.requestBody.description)]
          : []),
        ...(operation.requestBody.required
          ? [el('p', { class: 'kd-api-muted' }, t('opRequired'))]
          : []),
        ...operation.requestBody.contents.map((media) => this.media(media)),
      );
    }
    if (operation.responses.length > 0) {
      body.append(el('h4', {}, t('opResponses')));
      for (const response of operation.responses) {
        body.append(
          el(
            'div',
            { class: 'kd-api-response-doc' },
            el('strong', {}, response.status),
            ...(response.description
              ? [' ', el('span', { class: 'kd-api-description' }, response.description)]
              : []),
            ...response.contents.map((media) => this.media(media)),
          ),
        );
      }
    }
    const tryIt = button(t('tryIt'), () => this.tryIt(operation));
    if (tryItMethod(operation) === null) {
      tryIt.disabled = true;
      body.append(tryIt, el('span', { class: 'kd-api-muted' }, ' ', t('tryItUnsupported')));
    } else {
      body.append(tryIt, el('span', { class: 'kd-api-muted' }, ' ', t('tryItHint')));
    }
    return body;
  }

  private parameterRow(parameter: ApiSpecParameter): HTMLElement {
    const { t } = this;
    return el(
      'tr',
      {},
      el('th', { scope: 'row', class: 'kd-api-wrap' }, parameter.name),
      el('td', {}, t(`paramIn.${parameter.in}`)),
      el('td', {}, parameter.required ? t('opRequired') : ''),
      el(
        'td',
        { class: 'kd-api-wrap' },
        ...(parameter.schema ? [renderSchema(parameter.schema, t)] : []),
        ...(parameter.description
          ? [el('div', { class: 'kd-api-description' }, parameter.description)]
          : []),
        ...(parameter.example !== null
          ? [
              el(
                'div',
                { class: 'kd-api-muted' },
                t('schemaExample', { example: parameter.example }),
              ),
            ]
          : []),
      ),
    );
  }

  private media(media: ApiSpecMedia): HTMLElement {
    const { t } = this;
    return el(
      'div',
      { class: 'kd-api-media' },
      el('code', {}, media.mediaType),
      ...(media.schema ? [renderSchema(media.schema, t)] : []),
      ...(media.example !== null ? [el('pre', { class: 'kd-api-example' }, media.example)] : []),
    );
  }

  /** Opens a request tab filled from the operation. Never sends anything. */
  private tryIt(operation: ApiSpecOperation): void {
    if (!this.spec) return;
    const built = buildTryItTemplate(operation, this.chosenServer(), this.specUrl());
    if (built === null) return;
    const id = this.context.services.openTab(API_REQUEST_TAB_KIND, {
      template: built.template,
      collection: null,
      fromSpec: { remote: this.spec.remote, escaped: built.escaped },
    });
    this.context.services.focusTab(id);
  }
}
