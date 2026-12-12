import type {
  ApiCollection,
  ApiCollectionSummary,
  ApiEnvironment,
  ApiRequestTemplate,
  BoafodeskApi,
} from '@boafodesk/contracts';
import { showDialog } from './dialog';
import { button, el, errorMessage, field, setOptions, type Translate } from './dom';
import { EnvironmentsEditor } from './environments-editor';
import type { CollectionBinding } from './request-state';

const SCRATCH = '';

export interface CollectionPanelOptions {
  readonly api: BoafodeskApi;
  readonly t: Translate;
  /** The tab's own element, for dialogs. */
  readonly dialogHost: () => HTMLElement;
  /** The user picked a collection, an environment, or scratch (null). */
  readonly onBindingChange: (binding: CollectionBinding | null) => void;
  /** The user opened a saved request. */
  readonly onOpenRequest: (slug: string, template: ApiRequestTemplate) => void;
  /** The saved request this tab shows was deleted. */
  readonly onDeletedCurrent: () => void;
}

/**
 * The panel of a request tab: pick a collection or scratch, pick an
 * environment, open or delete saved requests, create or open collections,
 * and edit environments. Main owns the files. The panel holds only the lists
 * it last read.
 */
export class CollectionPanel {
  readonly element = el('aside', { class: 'kd-api-panel', 'aria-label': '' });
  private collections: ApiCollectionSummary[] = [];
  private collection: ApiCollection | null = null;
  private environments: ApiEnvironment[] = [];
  private binding: CollectionBinding | null = null;
  private readonly scopeSelect = el('select', { class: 'kd-select' });
  private readonly envSelect = el('select', { class: 'kd-select' });
  private readonly envField: HTMLElement;
  private readonly requestList = el('ul', { class: 'kd-api-list' });
  private readonly message = el('p', { class: 'kd-api-error', role: 'alert' });
  private readonly editor: EnvironmentsEditor;
  private readonly editEnvironments: HTMLButtonElement;
  private loadSeq = 0;

  constructor(private readonly options: CollectionPanelOptions) {
    const { t } = options;
    this.element.setAttribute('aria-label', t('panelLabel'));
    this.editor = new EnvironmentsEditor({
      api: options.api,
      t,
      onSaved: () => void this.loadEnvironments(),
    });
    this.editEnvironments = button(t('envEdit'), () => {
      if (this.binding) void this.editor.open(this.binding.collectionId);
    });
    this.envField = field(t('environmentLabel'), this.envSelect);
    this.scopeSelect.addEventListener('change', () => this.pickCollection(this.scopeSelect.value));
    this.envSelect.addEventListener('change', () => {
      if (!this.binding) return;
      this.binding = { ...this.binding, environmentId: this.envSelect.value || null };
      options.onBindingChange(this.binding);
    });
    this.element.append(
      el('h3', {}, t('collectionHeading')),
      field(t('scopeLabel'), this.scopeSelect),
      el(
        'div',
        { class: 'kd-api-row' },
        button(t('collectionNew'), () => void this.create()),
        button(t('collectionOpen'), () => void this.openFolder()),
      ),
      this.envField,
      this.editEnvironments,
      this.message,
      el('h4', {}, t('requestsHeading')),
      this.requestList,
      this.editor.element,
    );
    this.renderScope();
  }

  /** Reads the list of collections again, e.g. after api:collections:changed. */
  async refresh(): Promise<void> {
    try {
      this.collections = await this.options.api.invoke('api:collections:list');
      this.message.textContent = '';
    } catch (error) {
      this.message.textContent = this.options.t('collectionLoadFailed', {
        message: errorMessage(error),
      });
    }
    this.renderScope();
    await this.loadCollection();
  }

  /** The tab's binding changed from outside (restore, open a saved request). */
  setBinding(binding: CollectionBinding | null): void {
    const changedCollection = binding?.collectionId !== this.binding?.collectionId;
    this.binding = binding;
    this.renderScope();
    if (changedCollection) void this.loadCollection();
    else this.renderEnvironments();
  }

  /** The collection the panel shows, for Save. */
  currentCollection(): ApiCollection | null {
    return this.collection;
  }

  private pickCollection(id: string): void {
    this.binding = id === SCRATCH ? null : { collectionId: id, slug: null, environmentId: null };
    this.options.onBindingChange(this.binding);
    void this.loadCollection();
  }

  private renderScope(): void {
    const { t } = this.options;
    const known = new Set(this.collections.map((entry) => entry.id));
    const options = [
      { value: SCRATCH, label: t('scopeScratch') },
      ...this.collections.map((entry) => ({
        value: entry.id,
        label: entry.available ? entry.name : t('collectionUnavailable', { name: entry.name }),
      })),
    ];
    // A bound collection the list does not hold (yet) still has to show as selected.
    if (this.binding && !known.has(this.binding.collectionId)) {
      options.push({ value: this.binding.collectionId, label: t('collectionUnknown') });
    }
    setOptions(this.scopeSelect, options, this.binding?.collectionId ?? SCRATCH);
    this.envField.hidden = this.binding === null;
    this.editEnvironments.hidden = this.binding === null;
    if (this.binding === null) this.editor.close();
  }

  private async loadCollection(): Promise<void> {
    const seq = (this.loadSeq += 1);
    const binding = this.binding;
    if (binding === null) {
      this.collection = null;
      this.environments = [];
      this.renderRequests();
      return;
    }
    try {
      const [collection, environments] = await Promise.all([
        this.options.api.invoke('api:collections:get', { collectionId: binding.collectionId }),
        this.options.api.invoke('api:environments:get', { collectionId: binding.collectionId }),
      ]);
      if (seq !== this.loadSeq) return;
      this.collection = collection;
      this.environments = environments.environments;
      this.message.textContent = '';
    } catch (error) {
      if (seq !== this.loadSeq) return;
      this.collection = null;
      this.environments = [];
      this.message.textContent = this.options.t('collectionLoadFailed', {
        message: errorMessage(error),
      });
    }
    this.renderRequests();
    this.renderEnvironments();
  }

  private async loadEnvironments(): Promise<void> {
    if (!this.binding) return;
    try {
      const file = await this.options.api.invoke('api:environments:get', {
        collectionId: this.binding.collectionId,
      });
      this.environments = file.environments;
      this.renderEnvironments();
    } catch (error) {
      this.message.textContent = this.options.t('collectionLoadFailed', {
        message: errorMessage(error),
      });
    }
  }

  private renderEnvironments(): void {
    const { t } = this.options;
    const wanted = this.binding?.environmentId ?? '';
    const present = this.environments.some((environment) => environment.id === wanted);
    setOptions(
      this.envSelect,
      [
        { value: '', label: t('environmentNone') },
        ...this.environments.map((environment) => ({
          value: environment.id,
          label: environment.name,
        })),
      ],
      present ? wanted : '',
    );
    if (this.binding && !present && wanted !== '') {
      this.binding = { ...this.binding, environmentId: null };
      this.options.onBindingChange(this.binding);
    }
  }

  private renderRequests(): void {
    const { t } = this.options;
    const collection = this.collection;
    if (collection === null) {
      this.requestList.replaceChildren(
        el(
          'li',
          { class: 'kd-api-muted' },
          t(this.binding ? 'requestsUnavailable' : 'requestsScratch'),
        ),
      );
      return;
    }
    if (collection.requests.length === 0 && collection.skipped.length === 0) {
      this.requestList.replaceChildren(el('li', { class: 'kd-api-muted' }, t('requestsEmpty')));
      return;
    }
    this.requestList.replaceChildren(
      ...collection.requests.map((entry) => {
        const open = button(
          `${entry.method} ${entry.name}`,
          () => void this.openRequest(entry.slug),
        );
        open.setAttribute('aria-label', t('requestOpenLabel', { name: entry.name }));
        const remove = button(
          t('requestDelete'),
          () => void this.deleteRequest(entry.slug, entry.name),
        );
        remove.setAttribute('aria-label', t('requestDeleteLabel', { name: entry.name }));
        return el('li', { class: 'kd-api-row' }, open, remove);
      }),
      ...collection.skipped.map((skip) =>
        el(
          'li',
          { class: 'kd-api-muted kd-api-wrap' },
          t('requestSkipped', { file: skip.file, reason: skip.reason }),
        ),
      ),
    );
  }

  private async openRequest(slug: string): Promise<void> {
    if (!this.binding) return;
    try {
      const template = await this.options.api.invoke('api:requests:get', {
        collectionId: this.binding.collectionId,
        slug,
      });
      this.binding = { ...this.binding, slug };
      this.options.onOpenRequest(slug, template);
    } catch (error) {
      this.message.textContent = this.options.t('requestOpenFailed', {
        message: errorMessage(error),
      });
    }
  }

  private async deleteRequest(slug: string, name: string): Promise<void> {
    if (!this.binding) return;
    const { t } = this.options;
    const confirmed = await showDialog(this.options.dialogHost(), {
      title: t('requestDeleteTitle'),
      paragraphs: [t('requestDeleteBody', { name })],
      confirmLabel: t('requestDelete'),
      cancelLabel: t('dialogCancel'),
      focus: 'cancel',
    });
    if (confirmed !== true) return;
    try {
      await this.options.api.invoke('api:requests:delete', {
        collectionId: this.binding.collectionId,
        slug,
      });
      if (this.binding.slug === slug) {
        this.binding = { ...this.binding, slug: null };
        this.options.onDeletedCurrent();
      }
      await this.loadCollection();
    } catch (error) {
      this.message.textContent = t('requestDeleteFailed', { message: errorMessage(error) });
    }
  }

  private async create(): Promise<void> {
    const { t } = this.options;
    const name = await showDialog(this.options.dialogHost(), {
      title: t('collectionNewTitle'),
      paragraphs: [t('collectionNewBody')],
      confirmLabel: t('collectionNewConfirm'),
      cancelLabel: t('dialogCancel'),
      focus: 'confirm',
      input: { label: t('collectionNameLabel'), value: '', maxLength: 256 },
    });
    if (typeof name !== 'string' || name === '') return;
    try {
      const created = await this.options.api.invoke('api:collections:create', { name });
      if (created) await this.adopt(created);
    } catch (error) {
      this.message.textContent = t('collectionCreateFailed', { message: errorMessage(error) });
    }
  }

  private async openFolder(): Promise<void> {
    try {
      const opened = await this.options.api.invoke('api:collections:open');
      if (opened) await this.adopt(opened);
    } catch (error) {
      this.message.textContent = this.options.t('collectionOpenFailed', {
        message: errorMessage(error),
      });
    }
  }

  private async adopt(collection: ApiCollection): Promise<void> {
    this.collections = await this.options.api.invoke('api:collections:list');
    this.binding = { collectionId: collection.id, slug: null, environmentId: null };
    this.renderScope();
    this.options.onBindingChange(this.binding);
    await this.loadCollection();
  }
}
