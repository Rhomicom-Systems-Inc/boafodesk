import type { ApiScope, BoafodeskApi } from '@boafodesk/contracts';
import { button, el, errorMessage, uniqueId, type Translate } from './dom';

export interface SecretFieldOptions {
  readonly api: BoafodeskApi;
  readonly t: Translate;
  readonly label: string;
  readonly scope: () => ApiScope;
  /** The vault name this field stores under. The only thing the tab keeps. */
  readonly name: () => string;
  /** The name or its saved state changed. */
  readonly onChange?: () => void;
}

/**
 * A write-only secret field. The value goes to main once, through
 * api:secret:set, and the input is cleared. The tab keeps the secret's name
 * and whether it is saved, never the value. With a saved secret the field
 * shows "Saved in vault" with Replace and Delete.
 */
export class SecretField {
  readonly element: HTMLElement;
  private saved = false;
  private replacing = false;
  private readonly input: HTMLInputElement;
  private readonly status = el('span', { class: 'kd-badge', role: 'status' });
  private readonly error = el('p', { class: 'kd-api-error', role: 'alert' });
  private readonly savedRow = el('div', { class: 'kd-api-row' });
  private readonly entryRow = el('div', { class: 'kd-api-row' });

  constructor(private readonly options: SecretFieldOptions) {
    const { t } = options;
    const id = uniqueId('kd-api-secret');
    this.input = el('input', {
      type: 'password',
      id,
      class: 'kd-input kd-api-input',
      autocomplete: 'off',
      spellcheck: 'false',
      maxlength: '16384',
    });
    const save = button(t('secretSave'), () => void this.save(), 'kd-btn-primary');
    const replace = button(t('secretReplace'), () => {
      this.replacing = true;
      this.render();
      this.input.focus();
    });
    const remove = button(t('secretDelete'), () => void this.remove());
    replace.setAttribute('aria-label', t('secretReplaceLabel', { label: options.label }));
    remove.setAttribute('aria-label', t('secretDeleteLabel', { label: options.label }));
    this.status.textContent = t('secretSaved');
    this.savedRow.append(this.status, replace, remove);
    this.entryRow.append(this.input, save);
    this.element = el(
      'div',
      { class: 'kd-field kd-api-field' },
      el('label', { for: id }, options.label),
      this.savedRow,
      this.entryRow,
      this.error,
    );
    this.render();
  }

  /** Sets whether the vault already holds this secret, e.g. from api:secret:list. */
  setSaved(saved: boolean): void {
    this.saved = saved;
    this.replacing = false;
    this.render();
  }

  isSaved(): boolean {
    return this.saved;
  }

  private render(): void {
    this.savedRow.hidden = !this.saved || this.replacing;
    this.entryRow.hidden = this.saved && !this.replacing;
  }

  private async save(): Promise<void> {
    const value = this.input.value;
    if (value === '') return;
    this.input.value = '';
    this.error.textContent = '';
    try {
      await this.options.api.invoke('api:secret:set', {
        scope: this.options.scope(),
        name: this.options.name(),
        value,
      });
      this.saved = true;
      this.replacing = false;
      this.render();
      this.options.onChange?.();
    } catch (error) {
      this.error.textContent = this.options.t('secretSaveFailed', { message: errorMessage(error) });
    }
  }

  private async remove(): Promise<void> {
    this.error.textContent = '';
    try {
      await this.options.api.invoke('api:secret:delete', {
        scope: this.options.scope(),
        name: this.options.name(),
      });
      this.saved = false;
      this.replacing = false;
      this.render();
      this.options.onChange?.();
    } catch (error) {
      this.error.textContent = this.options.t('secretDeleteFailed', {
        message: errorMessage(error),
      });
    }
  }
}
