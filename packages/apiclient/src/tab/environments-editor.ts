import {
  apiVariableNameSchema,
  type ApiEnvironment,
  type ApiScope,
  type ApiTokenFinding,
  type BoafodeskApi,
} from '@boafodesk/contracts';
import { button, el, errorMessage, field, setOptions, type Translate } from './dom';
import { SecretField } from './secret-field';

export interface EnvironmentsEditorOptions {
  readonly api: BoafodeskApi;
  readonly t: Translate;
  /** The environments or their names changed on disk. */
  readonly onSaved: () => void;
}

function envId(name: string, taken: ReadonlySet<string>): string {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'env';
  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
  return id;
}

/**
 * Edits a collection's environments: plain variables, stored in
 * environments.json as typed, and secret variables, which are names in the
 * file and values in the vault only (api:secret:set, write-only).
 */
export class EnvironmentsEditor {
  readonly element = el('section', { class: 'kd-api-section kd-card', hidden: '' });
  private collectionId: string | null = null;
  private environments: ApiEnvironment[] = [];
  private selected = 0;
  private findings: ApiTokenFinding[] = [];
  private readonly select = el('select', { class: 'kd-select' });
  private readonly body = el('div');
  private readonly message = el('p', { class: 'kd-api-error', role: 'alert' });
  private readonly findingsBox = el('div', { role: 'alert' });

  constructor(private readonly options: EnvironmentsEditorOptions) {
    const { t } = options;
    this.select.setAttribute('aria-label', t('envSelectLabel'));
    this.select.addEventListener('change', () => {
      this.selected = Number(this.select.value);
      this.render();
    });
    this.element.append(
      el('h3', {}, t('envHeading')),
      el(
        'div',
        { class: 'kd-api-row' },
        this.select,
        button(t('envAdd'), () => this.add()),
        button(t('envDelete'), () => this.deleteSelected()),
      ),
      this.body,
      this.findingsBox,
      this.message,
      el(
        'div',
        { class: 'kd-api-row' },
        button(t('envSave'), () => void this.save(false), 'kd-btn-primary'),
        button(t('envClose'), () => this.close()),
      ),
    );
  }

  async open(collectionId: string): Promise<void> {
    this.collectionId = collectionId;
    this.message.textContent = '';
    this.findings = [];
    try {
      const file = await this.options.api.invoke('api:environments:get', { collectionId });
      this.environments = file.environments.map((environment) => ({
        ...environment,
        variables: environment.variables.map((row) => ({ ...row })),
        secrets: [...environment.secrets],
      }));
    } catch (error) {
      this.environments = [];
      this.message.textContent = this.options.t('envLoadFailed', { message: errorMessage(error) });
    }
    this.selected = 0;
    this.element.hidden = false;
    this.render();
  }

  close(): void {
    this.element.hidden = true;
  }

  private current(): ApiEnvironment | null {
    return this.environments[this.selected] ?? null;
  }

  private scope(environment: ApiEnvironment): ApiScope {
    return {
      kind: 'collection',
      collectionId: this.collectionId ?? '',
      environmentId: environment.id,
    };
  }

  private add(): void {
    const taken = new Set(this.environments.map((environment) => environment.id));
    const name = this.options.t('envNewName', { n: this.environments.length + 1 });
    this.environments.push({ id: envId(name, taken), name, variables: [], secrets: [] });
    this.selected = this.environments.length - 1;
    this.render();
  }

  private deleteSelected(): void {
    if (this.current() === null) return;
    this.environments.splice(this.selected, 1);
    this.selected = Math.max(0, this.selected - 1);
    this.render();
  }

  private render(): void {
    const { t } = this.options;
    setOptions(
      this.select,
      this.environments.map((environment, index) => ({
        value: String(index),
        label: environment.name,
      })),
      String(this.selected),
    );
    const environment = this.current();
    if (environment === null) {
      this.body.replaceChildren(el('p', { class: 'kd-api-muted' }, t('envNone')));
      this.renderFindings();
      return;
    }
    const name = el('input', { type: 'text', class: 'kd-input kd-api-input', maxlength: '128' });
    name.value = environment.name;
    name.addEventListener('input', () => {
      if (name.value.trim() === '') return;
      environment.name = name.value;
      const option = this.select.options[this.selected];
      if (option) option.textContent = name.value;
    });

    const variables = el('div', { role: 'group', 'aria-label': t('envVariables') });
    environment.variables.forEach((variable, index) => {
      const nameInput = el('input', {
        type: 'text',
        class: 'kd-input kd-api-input',
        spellcheck: 'false',
        'aria-label': t('envVariableName', { n: index + 1 }),
      });
      nameInput.value = variable.name;
      nameInput.addEventListener('input', () => (variable.name = nameInput.value));
      const valueInput = el('input', {
        type: 'text',
        class: 'kd-input kd-api-input',
        spellcheck: 'false',
        'aria-label': t('envVariableValue', { n: index + 1 }),
      });
      valueInput.value = variable.value;
      valueInput.addEventListener('input', () => (variable.value = valueInput.value));
      variables.append(
        el(
          'div',
          { class: 'kd-api-row' },
          nameInput,
          valueInput,
          button(t('removeRow'), () => {
            environment.variables.splice(index, 1);
            this.render();
          }),
        ),
      );
    });

    const secrets = el('div', { role: 'group', 'aria-label': t('envSecrets') });
    const fields: { name: string; field: SecretField }[] = [];
    environment.secrets.forEach((secretName, index) => {
      const secretField = new SecretField({
        api: this.options.api,
        t,
        label: secretName,
        scope: () => this.scope(environment),
        name: () => secretName,
      });
      fields.push({ name: secretName, field: secretField });
      secrets.append(
        el(
          'div',
          { class: 'kd-api-row' },
          secretField.element,
          button(t('envRemoveSecret'), () => void this.removeSecret(environment, index)),
        ),
      );
    });
    const newSecret = el('input', {
      type: 'text',
      class: 'kd-input kd-api-input',
      spellcheck: 'false',
      'aria-label': t('envNewSecretName'),
      placeholder: t('envNewSecretName'),
    });
    const addSecret = button(t('envAddSecret'), () => {
      const parsed = apiVariableNameSchema.safeParse(newSecret.value.trim());
      if (!parsed.success || environment.secrets.includes(parsed.data)) {
        this.message.textContent = t('envBadSecretName');
        return;
      }
      this.message.textContent = '';
      environment.secrets.push(parsed.data);
      this.render();
    });

    this.body.replaceChildren(
      field(t('envName'), name),
      el('h4', {}, t('envVariables')),
      variables,
      button(t('envAddVariable'), () => {
        environment.variables.push({ name: '', value: '' });
        this.render();
      }),
      el('h4', {}, t('envSecrets')),
      el('p', { class: 'kd-api-muted' }, t('envSecretsHint', { example: '{{secret:name}}' })),
      secrets,
      el('div', { class: 'kd-api-row' }, newSecret, addSecret),
    );
    this.renderFindings();
    void this.markSaved(environment, fields);
  }

  private async markSaved(
    environment: ApiEnvironment,
    fields: readonly { name: string; field: SecretField }[],
  ): Promise<void> {
    if (fields.length === 0) return;
    try {
      const list = await this.options.api.invoke('api:secret:list', {
        scope: this.scope(environment),
      });
      const names = new Set(list.secrets.map((secret) => secret.name));
      for (const entry of fields) entry.field.setSaved(names.has(entry.name));
    } catch (error) {
      this.message.textContent = this.options.t('envLoadFailed', { message: errorMessage(error) });
    }
  }

  private async removeSecret(environment: ApiEnvironment, index: number): Promise<void> {
    const name = environment.secrets[index];
    if (name === undefined) return;
    try {
      await this.options.api.invoke('api:secret:delete', {
        scope: this.scope(environment),
        name,
      });
    } catch (error) {
      this.message.textContent = this.options.t('secretDeleteFailed', {
        message: errorMessage(error),
      });
      return;
    }
    environment.secrets.splice(index, 1);
    this.render();
  }

  private renderFindings(): void {
    const { t } = this.options;
    if (this.findings.length === 0) {
      this.findingsBox.replaceChildren();
      return;
    }
    this.findingsBox.replaceChildren(
      el('p', { class: 'kd-api-warn' }, t('envTokensFound')),
      el(
        'ul',
        {},
        ...this.findings.map((finding) =>
          el(
            'li',
            {},
            t('finding', {
              where: finding.where,
              name: finding.name ?? '',
              reason: finding.reason,
            }),
          ),
        ),
      ),
      button(t('saveAnyway'), () => void this.save(true)),
    );
  }

  private async save(allowTokens: boolean): Promise<void> {
    if (this.collectionId === null) return;
    const { t } = this.options;
    this.message.textContent = '';
    const cleaned = this.environments.map((environment) => ({
      ...environment,
      variables: environment.variables.filter((row) => row.name.trim() !== ''),
    }));
    try {
      const result = await this.options.api.invoke('api:environments:save', {
        collectionId: this.collectionId,
        environments: { version: 1, environments: cleaned },
        allowTokens,
      });
      this.findings = result.saved ? [] : result.findings;
      if (result.saved) {
        this.environments = cleaned;
        this.message.textContent = '';
        this.options.onSaved();
      }
      this.render();
    } catch (error) {
      this.message.textContent = t('envSaveFailed', { message: errorMessage(error) });
    }
  }
}
