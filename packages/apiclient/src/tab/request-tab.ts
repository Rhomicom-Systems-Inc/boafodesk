import {
  API_FORBIDDEN_HEADERS,
  API_REQUEST_TAB_KIND,
  apiMethodSchema,
  type ApiError,
  type ApiRequestTemplate,
  type ApiScope,
  type ApiTokenFinding,
  type BoafodeskApi,
  type TabContext,
  type TabInstance,
  type TabKind,
} from '@boafodesk/contracts';
import { createReadOnlyView } from '@boafodesk/editor-code/read-only-view';
import { CollectionPanel } from './collection-panel';
import { showDialog } from './dialog';
import { boafodesk, button, el, errorMessage, field, formatBytes, setOptions } from './dom';
import { errorText } from './errors';
import { KeyValueEditor } from './kv-editor';
import { localTargetKind } from './local-target';
import {
  createRequestTabState,
  requestTabStateSchema,
  restoreRequestTabState,
  type CollectionBinding,
  type FromSpec,
  type RequestTabState,
} from './request-state';
import { ResponseView, type BodyViewFactory } from './response-view';
import { SecretField } from './secret-field';
import { stripTokens } from './session-template';
import '@boafodesk/ui/primitives.css';
import '../apiclient.css';

export interface RequestTabDeps {
  readonly api?: () => BoafodeskApi;
  /** The read-only view for response bodies. Tests pass a fake. */
  readonly createBodyView?: BodyViewFactory;
}

export function createRequestTabKind(deps: RequestTabDeps = {}): TabKind<RequestTabState> {
  return {
    id: API_REQUEST_TAB_KIND,
    titleKey: 'apiclient:requestTabTitle',
    stateSchema: requestTabStateSchema,
    create: createRequestTabState,
    restore: restoreRequestTabState,
    render(host, state, context) {
      return new RequestTab(
        host,
        state,
        context,
        (deps.api ?? boafodesk)(),
        deps.createBodyView ?? createReadOnlyView,
      );
    },
  };
}

type BodyKind = ApiRequestTemplate['body']['kind'];
type AuthKind = ApiRequestTemplate['auth']['kind'];

const BODY_KINDS: readonly BodyKind[] = ['none', 'json', 'form', 'raw'];
const AUTH_KINDS: readonly AuthKind[] = ['none', 'basic', 'bearer', 'apiKey'];
const FORBIDDEN = new Set<string>(API_FORBIDDEN_HEADERS);
const DEFAULT_SECRET_NAMES = {
  basic: 'auth-password',
  bearer: 'auth-token',
  apiKey: 'auth-apikey',
} as const;

/** Names in a URL path written `{name}`, not `{{name}}`. */
export function pathParamNames(url: string): string[] {
  const names: string[] = [];
  for (const match of url.matchAll(/(?<!\{)\{([^{}/?#\s]+)\}(?!\})/g)) {
    const name = match[1];
    if (name !== undefined && !names.includes(name)) names.push(name);
  }
  return names;
}

/** A header the net module refuses, or one with CR or LF. null when all are fine. */
export function headerProblem(template: ApiRequestTemplate): ApiError | null {
  const rows: { name: string; value: string }[] = template.headers
    .filter((row) => row.enabled)
    .map((row) => ({ name: row.name, value: row.value }));
  if (template.auth.kind === 'apiKey' && template.auth.in === 'header') {
    rows.push({ name: template.auth.name, value: '' });
  }
  for (const row of rows) {
    if (/[\r\n]/.test(row.name) || /[\r\n]/.test(row.value)) {
      return { code: 'forbidden-header', name: row.name, reason: 'invalid' };
    }
    if (FORBIDDEN.has(row.name.trim().toLowerCase())) {
      return { code: 'forbidden-header', name: row.name, reason: 'forbidden' };
    }
  }
  return null;
}

class RequestTab implements TabInstance<RequestTabState> {
  private readonly root: HTMLElement;
  private readonly t: TabContext['t'];
  private binding: CollectionBinding | null;
  private fromSpec: FromSpec | null;
  private disposed = false;
  private sequence = 0;
  private running: string | null = null;
  private confirmedTarget: string | null = null;
  private allowedRedirects: string[] = [];
  private readonly unsubscribe: (() => void)[] = [];

  private readonly nameInput = el('input', {
    type: 'text',
    class: 'kd-input kd-api-input',
    maxlength: '256',
  });
  private readonly methodSelect = el('select', { class: 'kd-select' });
  private readonly urlInput = el('input', {
    type: 'text',
    class: 'kd-input kd-api-input kd-api-url',
    spellcheck: 'false',
    autocomplete: 'off',
    'aria-label': '',
  });
  private readonly sendButton: HTMLButtonElement;
  private readonly cancelButton: HTMLButtonElement;
  private readonly pathParamsBox = el('div', { role: 'group' });
  private readonly pathValues = new Map<string, string>();
  private readonly params: KeyValueEditor;
  private readonly headers: KeyValueEditor;
  private readonly form: KeyValueEditor;
  private readonly bodyKind = el('select', { class: 'kd-select' });
  private readonly bodyText = el('textarea', {
    class: 'kd-input kd-api-textarea',
    spellcheck: 'false',
    rows: '8',
  });
  private readonly contentType = el('input', {
    type: 'text',
    class: 'kd-input kd-api-input',
    spellcheck: 'false',
    maxlength: '256',
  });
  private readonly bodyTextField: HTMLElement;
  private readonly contentTypeField: HTMLElement;
  private readonly formBox: HTMLElement;
  private readonly authKind = el('select', { class: 'kd-select' });
  private readonly authUser = el('input', {
    type: 'text',
    class: 'kd-input kd-api-input',
    autocomplete: 'off',
    spellcheck: 'false',
  });
  private readonly authKeyName = el('input', {
    type: 'text',
    class: 'kd-input kd-api-input',
    spellcheck: 'false',
    maxlength: '256',
  });
  private readonly authKeyIn = el('select', { class: 'kd-select' });
  private authSecretNames: Record<'basic' | 'bearer' | 'apiKey', string> = {
    ...DEFAULT_SECRET_NAMES,
  };
  private readonly secretFields: Record<'basic' | 'bearer' | 'apiKey', SecretField>;
  private readonly authBoxes: Record<'basic' | 'bearer' | 'apiKey', HTMLElement>;
  private readonly specNotice = el('p', { class: 'kd-banner', hidden: '' });
  private readonly sessionNotice = el('p', { class: 'kd-api-warn', hidden: '', role: 'status' });
  private readonly progress = el('progress', {
    class: 'kd-progress',
    max: '1',
    value: '0',
    hidden: '',
  });
  private readonly progressText = el('span', { class: 'kd-api-muted', 'aria-live': 'polite' });
  private readonly errorBox = el('div', { class: 'kd-api-section', role: 'alert', hidden: '' });
  private readonly actionStatus = el('p', { class: 'kd-api-muted', role: 'status' });
  private readonly curlBox = el('textarea', {
    class: 'kd-input kd-api-textarea',
    readonly: '',
    rows: '4',
    hidden: '',
    spellcheck: 'false',
  });
  private readonly findingsBox = el('div', { role: 'alert' });
  private readonly response: ResponseView;
  private readonly panel: CollectionPanel;

  constructor(
    host: HTMLElement,
    state: RequestTabState,
    private readonly context: TabContext,
    private readonly api: BoafodeskApi,
    createBodyView: BodyViewFactory,
  ) {
    this.t = (key, values) => context.t(`apiclient:${key}`, values);
    const { t } = this;
    this.binding = state.collection;
    this.fromSpec = state.fromSpec;
    this.response = new ResponseView({ api, t, createBodyView });
    const changed = (): void => this.changed();
    this.params = new KeyValueEditor(t, t('paramsHeading'), changed);
    this.headers = new KeyValueEditor(t, t('headersHeading'), changed);
    this.form = new KeyValueEditor(t, t('formFields'), changed);

    // A submit button, so Enter in the URL field sends through the form's submit handler.
    this.sendButton = button(t('send'), () => undefined, 'kd-btn-primary');
    this.sendButton.type = 'submit';
    this.cancelButton = button(t('cancel'), () => void this.cancel());
    this.cancelButton.hidden = true;
    this.urlInput.setAttribute('aria-label', t('urlLabel'));
    this.nameInput.setAttribute('aria-label', t('requestName'));
    this.methodSelect.setAttribute('aria-label', t('methodLabel'));

    setOptions(
      this.methodSelect,
      apiMethodSchema.options.map((method) => ({ value: method, label: method })),
      'GET',
    );
    setOptions(
      this.bodyKind,
      BODY_KINDS.map((kind) => ({ value: kind, label: t(`body.${kind}`) })),
      'none',
    );
    setOptions(
      this.authKind,
      AUTH_KINDS.map((kind) => ({ value: kind, label: t(`auth.${kind}`) })),
      'none',
    );
    setOptions(
      this.authKeyIn,
      [
        { value: 'header', label: t('auth.inHeader') },
        { value: 'query', label: t('auth.inQuery') },
      ],
      'header',
    );
    this.bodyTextField = field(t('bodyText'), this.bodyText);
    this.contentTypeField = field(t('contentTypeLabel'), this.contentType);
    this.formBox = this.form.element;

    const secret = (kind: 'basic' | 'bearer' | 'apiKey', label: string): SecretField =>
      new SecretField({
        api,
        t,
        label,
        scope: () => this.scope(),
        name: () => this.authSecretNames[kind],
        onChange: changed,
      });
    this.secretFields = {
      basic: secret('basic', t('auth.password')),
      bearer: secret('bearer', t('auth.token')),
      apiKey: secret('apiKey', t('auth.keyValue')),
    };
    this.authBoxes = {
      basic: el(
        'div',
        { class: 'kd-api-auth' },
        field(t('auth.username'), this.authUser),
        this.secretFields.basic.element,
      ),
      bearer: el('div', { class: 'kd-api-auth' }, this.secretFields.bearer.element),
      apiKey: el(
        'div',
        { class: 'kd-api-auth' },
        field(t('auth.keyName'), this.authKeyName),
        field(t('auth.keyIn'), this.authKeyIn),
        this.secretFields.apiKey.element,
      ),
    };

    this.panel = new CollectionPanel({
      api,
      t,
      dialogHost: () => this.root,
      onBindingChange: (binding) => {
        this.binding = binding;
        this.changed();
        void this.refreshSecrets();
      },
      onOpenRequest: (slug, template) => {
        this.fromSpecCleared();
        this.populate(template);
        this.binding = this.binding ? { ...this.binding, slug } : null;
        this.response.clear();
        this.errorBox.hidden = true;
        this.changed();
        void this.refreshSecrets();
      },
      onDeletedCurrent: () => {
        this.binding = this.binding ? { ...this.binding, slug: null } : null;
        this.changed();
      },
    });

    this.populate(state.template);
    this.bindControls();

    const main = el(
      'div',
      { class: 'kd-api-main' },
      el('h2', {}, t('requestTabTitle')),
      this.specNotice,
      el(
        'div',
        { class: 'kd-api-section kd-card' },
        field(t('requestName'), this.nameInput),
        el(
          'form',
          { class: 'kd-api-urlbar' },
          this.methodSelect,
          this.urlInput,
          this.sendButton,
          this.cancelButton,
        ),
        this.pathParamsBox,
        el('div', { class: 'kd-api-row' }, this.progress, this.progressText),
      ),
      this.errorBox,
      this.section(t('paramsHeading'), this.params.element),
      this.section(t('headersHeading'), this.headers.element),
      this.section(
        t('bodyHeading'),
        field(t('bodyKindLabel'), this.bodyKind),
        this.contentTypeField,
        this.bodyTextField,
        this.formBox,
      ),
      this.section(
        t('authHeading'),
        field(t('authKindLabel'), this.authKind),
        el('p', { class: 'kd-api-muted' }, t('authSecretHint')),
        this.authBoxes.basic,
        this.authBoxes.bearer,
        this.authBoxes.apiKey,
      ),
      el(
        'div',
        { class: 'kd-api-section kd-card' },
        el(
          'div',
          { class: 'kd-api-row' },
          button(t('copyCurl'), () => void this.copyCurl()),
          button(t('saveToCollection'), () => void this.saveRequest(false)),
        ),
        this.actionStatus,
        this.curlBox,
        this.findingsBox,
        this.sessionNotice,
      ),
      this.response.element,
    );
    this.root = el(
      'div',
      { class: 'kd-api', role: 'region', 'aria-label': t('requestTabTitle') },
      this.panel.element,
      main,
    );
    host.append(this.root);
    this.bindForm();
    this.renderSpecNotice();
    this.updateTitle();

    this.unsubscribe.push(
      api.on('api:request:progress', (payload) => this.onProgress(payload)),
      api.on('api:collections:changed', () => void this.panel.refresh()),
    );
    this.panel.setBinding(this.binding);
    void this.panel.refresh();
    void this.refreshSecrets();
  }

  private section(title: string, ...children: Node[]): HTMLElement {
    return el('section', { class: 'kd-api-section kd-card' }, el('h3', {}, title), ...children);
  }

  private bindForm(): void {
    const form = this.sendButton.form;
    form?.addEventListener('submit', (event) => {
      event.preventDefault();
      void this.send();
    });
  }

  private bindControls(): void {
    const changed = (): void => this.changed();
    this.nameInput.addEventListener('input', () => {
      this.updateTitle();
      changed();
    });
    this.methodSelect.addEventListener('change', changed);
    this.urlInput.addEventListener('input', () => {
      this.renderPathParams();
      changed();
    });
    this.bodyKind.addEventListener('change', () => {
      this.showBodyControls();
      changed();
    });
    this.bodyText.addEventListener('input', changed);
    this.contentType.addEventListener('input', changed);
    this.authKind.addEventListener('change', () => {
      this.showAuthControls();
      changed();
    });
    this.authUser.addEventListener('input', changed);
    this.authKeyName.addEventListener('input', changed);
    this.authKeyIn.addEventListener('change', changed);
  }

  // ---- State ----

  private scope(): ApiScope {
    return this.binding
      ? {
          kind: 'collection',
          collectionId: this.binding.collectionId,
          environmentId: this.binding.environmentId,
        }
      : { kind: 'scratch', tabId: this.context.tabId };
  }

  private populate(template: ApiRequestTemplate): void {
    this.nameInput.value = template.name;
    this.methodSelect.value = template.method;
    this.urlInput.value = template.url;
    this.pathValues.clear();
    for (const row of template.pathParams) this.pathValues.set(row.name, row.value);
    this.params.set(template.params);
    this.headers.set(template.headers);
    this.bodyKind.value = template.body.kind;
    this.bodyText.value =
      template.body.kind === 'json' || template.body.kind === 'raw' ? template.body.text : '';
    this.contentType.value = template.body.kind === 'raw' ? template.body.contentType : '';
    this.form.set(template.body.kind === 'form' ? template.body.fields : []);
    this.authKind.value = template.auth.kind;
    this.authSecretNames = { ...DEFAULT_SECRET_NAMES };
    this.authUser.value = '';
    this.authKeyName.value = '';
    this.authKeyIn.value = 'header';
    if (template.auth.kind === 'basic') {
      this.authUser.value = template.auth.username;
      this.authSecretNames.basic = template.auth.passwordSecret;
    } else if (template.auth.kind === 'bearer') {
      this.authSecretNames.bearer = template.auth.tokenSecret;
    } else if (template.auth.kind === 'apiKey') {
      this.authKeyName.value = template.auth.name;
      this.authKeyIn.value = template.auth.in;
      this.authSecretNames.apiKey = template.auth.valueSecret;
    }
    this.renderPathParams();
    this.showBodyControls();
    this.showAuthControls();
    this.updateTitle();
  }

  /** The template as the form holds it. */
  collect(): ApiRequestTemplate {
    const url = this.urlInput.value;
    const kind = this.bodyKind.value as BodyKind;
    let body: ApiRequestTemplate['body'] = { kind: 'none' };
    if (kind === 'json') body = { kind, text: this.bodyText.value };
    else if (kind === 'raw') {
      body = { kind, text: this.bodyText.value, contentType: this.contentType.value };
    } else if (kind === 'form') body = { kind, fields: this.form.get() };

    const authKind = this.authKind.value as AuthKind;
    let auth: ApiRequestTemplate['auth'] = { kind: 'none' };
    if (authKind === 'basic') {
      auth = {
        kind: authKind,
        username: this.authUser.value,
        passwordSecret: this.authSecretNames.basic,
      };
    } else if (authKind === 'bearer') {
      auth = { kind: authKind, tokenSecret: this.authSecretNames.bearer };
    } else if (authKind === 'apiKey') {
      auth = {
        kind: authKind,
        name: this.authKeyName.value.trim() || 'X-API-Key',
        in: this.authKeyIn.value === 'query' ? 'query' : 'header',
        valueSecret: this.authSecretNames.apiKey,
      };
    }
    return {
      version: 1,
      name: this.nameInput.value.trim() || this.t('defaultRequestName'),
      method: apiMethodSchema.parse(this.methodSelect.value),
      url,
      pathParams: pathParamNames(url).map((name) => ({
        name,
        value: this.pathValues.get(name) ?? '',
      })),
      params: this.params.get(),
      headers: this.headers.get(),
      body,
      auth,
    };
  }

  serialize(): RequestTabState {
    return {
      template: stripTokens(this.collect()).template,
      collection: this.binding,
      fromSpec: this.fromSpec,
    };
  }

  private changed(): void {
    const { findings } = stripTokens(this.collect());
    this.sessionNotice.hidden = findings.length === 0;
    this.sessionNotice.textContent =
      findings.length === 0 ? '' : this.t('sessionTokensRemoved', { count: findings.length });
    this.context.stateChanged();
  }

  private updateTitle(): void {
    this.context.setTitle(this.nameInput.value.trim() || this.t('requestTabTitle'));
  }

  private fromSpecCleared(): void {
    this.fromSpec = null;
    this.confirmedTarget = null;
    this.renderSpecNotice();
  }

  private renderSpecNotice(): void {
    const { t } = this;
    this.specNotice.hidden = this.fromSpec === null;
    if (this.fromSpec === null) return;
    const lines = [t('specNotice')];
    if (this.fromSpec.escaped) lines.push(t('specEscaped'));
    if (this.fromSpec.remote && localTargetKind(this.urlInput.value) !== null) {
      lines.push(t('specLocalWarning'));
    }
    this.specNotice.textContent = lines.join(' ');
  }

  // ---- Path parameters and controls ----

  private renderPathParams(): void {
    const names = pathParamNames(this.urlInput.value);
    const rows = names.map((name) => {
      const input = el('input', {
        type: 'text',
        class: 'kd-input kd-api-input',
        spellcheck: 'false',
        'aria-label': this.t('pathParamLabel', { name }),
      });
      input.value = this.pathValues.get(name) ?? '';
      input.addEventListener('input', () => {
        this.pathValues.set(name, input.value);
        this.changed();
      });
      return el(
        'div',
        { class: 'kd-api-row' },
        el('span', { class: 'kd-api-pathname' }, name),
        input,
      );
    });
    this.pathParamsBox.setAttribute('aria-label', this.t('pathParamsHeading'));
    this.pathParamsBox.replaceChildren(
      ...(rows.length > 0 ? [el('h4', {}, this.t('pathParamsHeading')), ...rows] : []),
    );
  }

  private showBodyControls(): void {
    const kind = this.bodyKind.value;
    this.bodyTextField.hidden = kind !== 'json' && kind !== 'raw';
    this.contentTypeField.hidden = kind !== 'raw';
    this.formBox.hidden = kind !== 'form';
  }

  private showAuthControls(): void {
    const kind = this.authKind.value;
    for (const name of ['basic', 'bearer', 'apiKey'] as const) {
      this.authBoxes[name].hidden = kind !== name;
    }
  }

  private async refreshSecrets(): Promise<void> {
    try {
      const list = await this.api.invoke('api:secret:list', { scope: this.scope() });
      if (this.disposed) return;
      const names = new Set(list.secrets.map((entry) => entry.name));
      for (const kind of ['basic', 'bearer', 'apiKey'] as const) {
        this.secretFields[kind].setSaved(names.has(this.authSecretNames[kind]));
      }
    } catch (error) {
      this.actionStatus.textContent = this.t('secretListFailed', { message: errorMessage(error) });
    }
  }

  // ---- Sending ----

  /** The URL with path parameters filled in, for the confirmation before a spec request. */
  private previewUrl(template: ApiRequestTemplate): string {
    let url = template.url;
    for (const row of template.pathParams) {
      if (row.value !== '') url = url.replaceAll(`{${row.name}}`, encodeURIComponent(row.value));
    }
    return url;
  }

  private async confirmSpecTarget(template: ApiRequestTemplate): Promise<boolean> {
    const { t } = this;
    const url = this.previewUrl(template);
    let origin: string | null;
    try {
      origin = new URL(url).origin;
    } catch {
      origin = null;
    }
    const key = origin ?? url;
    if (this.confirmedTarget === key) return true;
    const paragraphs = [
      origin !== null ? t('specTargetOrigin', { origin }) : t('specTargetUnknown'),
      t('specTargetUrl', { url }),
    ];
    if (this.fromSpec?.remote === true && localTargetKind(url) !== null) {
      paragraphs.push(t('specLocalWarning'));
    }
    const ok = await showDialog(this.root, {
      title: t('specTargetTitle'),
      paragraphs,
      confirmLabel: t('send'),
      cancelLabel: t('dialogCancel'),
      focus: 'cancel',
    });
    if (ok !== true) return false;
    this.confirmedTarget = key;
    return true;
  }

  private async send(): Promise<void> {
    if (this.running !== null) return;
    const template = this.collect();
    const problem = headerProblem(template);
    if (problem) {
      this.showError(problem);
      return;
    }
    if (this.fromSpec !== null && !(await this.confirmSpecTarget(template))) return;
    this.allowedRedirects = [];
    await this.run(template);
  }

  private async run(template: ApiRequestTemplate): Promise<void> {
    const { t } = this;
    this.sequence += 1;
    const requestId = `${this.context.tabId}-${this.sequence}`;
    this.running = requestId;
    this.response.clear();
    this.errorBox.hidden = true;
    this.curlBox.hidden = true;
    this.sendButton.disabled = true;
    this.cancelButton.hidden = false;
    this.progress.hidden = false;
    this.progress.removeAttribute('value');
    this.progressText.textContent = t('sending');
    try {
      const result = await this.api.invoke('api:request:send', {
        tabId: this.context.tabId,
        requestId,
        template,
        scope: this.scope(),
        allowRedirectTo: [...this.allowedRedirects],
      });
      if (this.disposed) return;
      if (result.ok) this.response.show(result.response);
      else this.showError(result.error);
    } catch (error) {
      if (this.disposed) return;
      this.showMessage(t('sendFailed', { message: errorMessage(error) }), []);
    } finally {
      if (!this.disposed) {
        this.running = null;
        this.sendButton.disabled = false;
        this.cancelButton.hidden = true;
        this.progress.hidden = true;
        this.progressText.textContent = '';
      }
    }
  }

  private async cancel(): Promise<void> {
    if (this.running === null) return;
    try {
      await this.api.invoke('api:request:cancel', { requestId: this.running });
    } catch (error) {
      this.actionStatus.textContent = this.t('cancelFailed', { message: errorMessage(error) });
    }
  }

  private onProgress(payload: {
    requestId: string;
    receivedBytes: number;
    contentLength: number | null;
  }): void {
    if (payload.requestId !== this.running) return;
    const { t } = this;
    if (payload.contentLength !== null && payload.contentLength > 0) {
      this.progress.max = payload.contentLength;
      this.progress.value = Math.min(payload.receivedBytes, payload.contentLength);
      this.progressText.textContent = t('progressOf', {
        received: formatBytes(payload.receivedBytes),
        total: formatBytes(payload.contentLength),
      });
    } else {
      this.progress.removeAttribute('value');
      this.progressText.textContent = t('progressReceived', {
        received: formatBytes(payload.receivedBytes),
      });
    }
  }

  // ---- Errors ----

  private showMessage(text: string, actions: HTMLElement[]): void {
    this.errorBox.hidden = false;
    this.errorBox.replaceChildren(el('p', { class: 'kd-api-error kd-api-wrap' }, text), ...actions);
  }

  private showError(error: ApiError): void {
    const { t } = this;
    const actions: HTMLElement[] = [];
    if (error.code === 'cert-invalid') {
      const certificate = error.certificate;
      if (certificate) {
        actions.push(
          el(
            'dl',
            { class: 'kd-api-cert' },
            el('dt', {}, t('certSubject')),
            el('dd', { class: 'kd-api-wrap' }, certificate.subject),
            el('dt', {}, t('certIssuer')),
            el('dd', { class: 'kd-api-wrap' }, certificate.issuer),
            el('dt', {}, t('certFingerprint')),
            el('dd', { class: 'kd-api-wrap' }, certificate.fingerprint256),
          ),
        );
      }
      actions.push(button(t('trustCertificate'), () => void this.trust(error.hostname)));
    } else if (error.code === 'redirect-needs-confirmation') {
      const origin = error.toOrigin;
      actions.push(
        button(t('resendTo', { origin }), () => {
          this.allowedRedirects.push(origin);
          void this.run(this.collect());
        }),
      );
    }
    this.showMessage(errorText(error, t), actions);
  }

  private async trust(hostname: string): Promise<void> {
    try {
      const result = await this.api.invoke('api:cert:trust', { hostname });
      if (result.trusted && !this.disposed) await this.run(this.collect());
    } catch (error) {
      this.showMessage(this.t('trustFailed', { message: errorMessage(error) }), []);
    }
  }

  // ---- Curl and save ----

  private async copyCurl(): Promise<void> {
    const { t } = this;
    this.actionStatus.textContent = '';
    try {
      const result = await this.api.invoke('api:curl', {
        template: this.collect(),
        scope: this.scope(),
      });
      if (!result.ok) {
        this.showError(result.error);
        return;
      }
      this.curlBox.hidden = false;
      this.curlBox.value = result.text;
      this.curlBox.select();
      try {
        await this.api.invoke('clipboard:writeText', { text: result.text });
        this.actionStatus.textContent = t('curlCopied');
      } catch {
        this.actionStatus.textContent = t('curlSelectToCopy');
      }
    } catch (error) {
      this.actionStatus.textContent = t('curlFailed', { message: errorMessage(error) });
    }
  }

  private async saveRequest(allowTokens: boolean): Promise<void> {
    const { t } = this;
    this.findingsBox.replaceChildren();
    if (this.binding === null) {
      this.actionStatus.textContent = t('saveNeedsCollection');
      return;
    }
    try {
      const result = await this.api.invoke('api:requests:save', {
        collectionId: this.binding.collectionId,
        slug: this.binding.slug,
        template: this.collect(),
        allowTokens,
      });
      if (result.saved) {
        this.binding = { ...this.binding, slug: result.slug };
        this.panel.setBinding(this.binding);
        this.actionStatus.textContent = t('saved', { name: this.nameInput.value.trim() });
        this.changed();
        void this.panel.refresh();
      } else {
        this.actionStatus.textContent = '';
        this.showFindings(result.findings);
      }
    } catch (error) {
      this.actionStatus.textContent = t('saveFailed', { message: errorMessage(error) });
    }
  }

  private showFindings(findings: readonly ApiTokenFinding[]): void {
    const { t } = this;
    this.findingsBox.replaceChildren(
      el('p', { class: 'kd-api-warn' }, t('tokensFound')),
      el(
        'ul',
        {},
        ...findings.map((finding) =>
          el(
            'li',
            {},
            t('finding', {
              where: t(`where.${finding.where}`),
              name: finding.name ?? '',
              reason: t(`reason.${finding.reason}`),
            }),
          ),
        ),
      ),
      el('p', { class: 'kd-api-muted' }, t('tokensAdvice')),
      button(t('saveAnyway'), () => void this.saveRequest(true)),
    );
  }

  // ---- Lifecycle ----

  focus(): void {
    this.urlInput.focus();
  }

  /** The user closed the tab: main cancels requests, deletes spool files and scratch secrets. */
  async close(): Promise<void> {
    try {
      await this.api.invoke('api:tab:closed', { tabId: this.context.tabId });
    } catch (error) {
      this.context.services.showStatus(this.t('closeFailed', { message: errorMessage(error) }));
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const off of this.unsubscribe.splice(0)) off();
    this.response.dispose();
    this.root.remove();
  }
}
