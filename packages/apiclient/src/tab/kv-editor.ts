import type { ApiKeyValue } from '@boafodesk/contracts';
import { button, el, uniqueId, type Translate } from './dom';

/** Rows of enabled, name and value, with add and remove. Used for query parameters, headers and form fields. */
export class KeyValueEditor {
  readonly element: HTMLElement;
  private rows: ApiKeyValue[] = [];
  private readonly list = el('div', { class: 'kd-api-rows' });

  constructor(
    private readonly t: Translate,
    private readonly label: string,
    private readonly onChange: () => void,
  ) {
    this.element = el(
      'div',
      { role: 'group', 'aria-label': label },
      this.list,
      button(t('addRow'), () => {
        this.rows.push({ name: '', value: '', enabled: true });
        this.render();
        this.onChange();
      }),
    );
  }

  get(): ApiKeyValue[] {
    return this.rows.map((row) => ({ ...row }));
  }

  set(rows: readonly ApiKeyValue[]): void {
    this.rows = rows.map((row) => ({ ...row }));
    this.render();
  }

  private render(): void {
    const { t } = this;
    this.list.replaceChildren(
      ...this.rows.map((row, index) => {
        const enabled = el('input', {
          type: 'checkbox',
          class: 'kd-checkbox',
          'aria-label': t('rowEnabled', { label: this.label, n: index + 1 }),
        });
        enabled.checked = row.enabled;
        const name = el('input', {
          type: 'text',
          class: 'kd-input kd-api-input',
          spellcheck: 'false',
          autocomplete: 'off',
          id: uniqueId('kd-api-row-name'),
          'aria-label': t('rowName', { label: this.label, n: index + 1 }),
          placeholder: t('namePlaceholder'),
        });
        name.value = row.name;
        const value = el('input', {
          type: 'text',
          class: 'kd-input kd-api-input',
          spellcheck: 'false',
          autocomplete: 'off',
          'aria-label': t('rowValue', { label: this.label, n: index + 1 }),
          placeholder: t('valuePlaceholder'),
        });
        value.value = row.value;
        enabled.addEventListener('change', () => this.update(index, { enabled: enabled.checked }));
        name.addEventListener('input', () => this.update(index, { name: name.value }));
        value.addEventListener('input', () => this.update(index, { value: value.value }));
        const remove = button(t('removeRow'), () => {
          this.rows.splice(index, 1);
          this.render();
          this.onChange();
        });
        remove.setAttribute('aria-label', t('removeRowLabel', { label: this.label, n: index + 1 }));
        return el('div', { class: 'kd-api-row' }, enabled, name, value, remove);
      }),
    );
  }

  private update(index: number, change: Partial<ApiKeyValue>): void {
    const row = this.rows[index];
    if (!row) return;
    this.rows[index] = { ...row, ...change };
    this.onChange();
  }
}
