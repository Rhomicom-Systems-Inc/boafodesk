import type {
  BoafodeskApi,
  EventPayload,
  SidebarTranslate,
  SidebarView,
  SidebarViewInstance,
  SshProfile,
  WorkbenchServices,
} from '@boafodesk/contracts';
import { createIcon } from '@boafodesk/ui/icons';
import { confirmDelete, connectProfile, editProfile, importOpenSshConfig } from './actions';
import { el, errorText, boafodesk, IMPORT_SESSIONS_COMMAND, type Translate } from './dom';
import {
  allFolderPaths,
  buildSessionTree,
  profileSummary,
  visibleRows,
  type SessionNode,
  type TreeRow,
} from './folder-tree';
import { SSH_KIND_ID } from './ssh-tab';
import { sshTabStateSchema } from './tab-state';
import './ssh.css';

export const SESSIONS_VIEW_ID = 'ssh.sessions';

function rowKey(node: SessionNode): string {
  return node.type === 'folder' ? `f:${node.path}` : `p:${node.profile.id}`;
}

/**
 * The saved SSH sessions as a tree grouped by folder. Keyboard: up and down
 * move, right opens a folder or goes to its first child, left closes a folder
 * or goes to its parent, Home and End jump, Enter connects or toggles a
 * folder, F2 edits and Delete deletes.
 */
/** The name for a copy of `name` that no profile in `taken` has yet. */
export function copyName(name: string, taken: readonly string[], t: Translate): string {
  const used = new Set(taken);
  let candidate = t('copyName', { name });
  for (let count = 2; used.has(candidate); count += 1) {
    candidate = t('copyNameNumbered', { name, count });
  }
  return candidate;
}

export class SessionsView implements SidebarViewInstance {
  private readonly root: HTMLElement;
  private readonly toolbar: HTMLElement;
  private readonly tree: HTMLUListElement;
  private readonly empty: HTMLElement;
  private readonly message: HTMLElement;
  private readonly editButton: HTMLButtonElement;
  private readonly duplicateButton: HTMLButtonElement;
  private readonly deleteButton: HTMLButtonElement;
  private readonly offChanged: () => void;
  private readonly offStatus: () => void;
  private readonly offActiveTab: () => void;
  private readonly expanded = new Set<string>();
  private readonly seen = new Set<string>();
  private profiles: SshProfile[] = [];
  private rows: TreeRow[] = [];
  private selected: string | null = null;
  private loadId = 0;
  private disposed = false;

  constructor(
    private readonly host: HTMLElement,
    private readonly services: WorkbenchServices,
    private readonly t: SidebarTranslate,
    private readonly api: BoafodeskApi = boafodesk(),
  ) {
    this.root = el('div', { class: 'kd-ssh kd-ssh-sessions' });
    this.toolbar = el('div', {
      class: 'kd-ssh-toolbar',
      role: 'toolbar',
      'aria-label': t('sessionsToolbar'),
    });
    let firstButton = true;
    const button = (label: string, run: () => void): HTMLButtonElement => {
      const node = el(
        'button',
        { type: 'button', class: 'kd-ssh-button', tabindex: firstButton ? '0' : '-1' },
        label,
      );
      firstButton = false;
      node.addEventListener('click', run);
      this.toolbar.append(node);
      return node;
    };
    button(t('new'), () => editProfile(this.services, null));
    this.editButton = button(t('edit'), () => this.editSelected());
    this.duplicateButton = button(t('duplicate'), () => this.run(this.duplicateSelected()));
    this.deleteButton = button(t('delete'), () => this.run(this.deleteSelected()));
    button(t('importConfig'), () => this.run(importOpenSshConfig(this.services, this.api)));
    button(t('importOtherApps'), () => this.run(this.services.runCommand(IMPORT_SESSIONS_COMMAND)));

    this.tree = el('ul', { class: 'kd-ssh-tree', role: 'tree', 'aria-label': t('sessionsTree') });
    this.empty = el('p', { class: 'kd-ssh-muted' }, t('sessionsEmpty'));
    this.message = el('p', { class: 'kd-ssh-error', role: 'alert' });
    this.root.append(this.toolbar, this.empty, this.tree, this.message);
    host.append(this.root);

    this.toolbar.addEventListener('keydown', (event) => this.onToolbarKeyDown(event));
    this.tree.addEventListener('keydown', (event) => this.onKeyDown(event));
    this.offChanged = this.api.on('ssh:profilesChanged', () => this.run(this.load()));
    this.offStatus = this.api.on('ssh:status', (payload) => this.updateStatusDots(payload));
    this.offActiveTab = this.services.onActiveTabChange(() => this.updateStatusDots());
    this.run(this.load());
  }

  focus(): void {
    const target = this.tree.querySelector<HTMLElement>('[tabindex="0"]');
    if (target) target.focus();
    else this.toolbar.querySelector<HTMLElement>('button:not(:disabled)')?.focus();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.offChanged();
    this.offStatus();
    this.offActiveTab();
    this.root.remove();
  }

  /** Runs an async action and shows its error under the tree. */
  private run(work: Promise<void>): void {
    work.catch((error: unknown) => {
      if (!this.disposed) this.message.textContent = errorText(error);
    });
  }

  private async load(): Promise<void> {
    const id = ++this.loadId;
    const profiles = await this.api.invoke('ssh:profiles:list');
    if (this.disposed || id !== this.loadId) return;
    this.profiles = profiles;
    this.message.textContent = '';
    this.render();
  }

  private selectedProfile(): SshProfile | null {
    const row = this.rows.find((candidate) => rowKey(candidate.node) === this.selected);
    return row?.node.type === 'profile' ? row.node.profile : null;
  }

  private connectedProfileIds(statusOverride?: EventPayload<'ssh:status'>): Set<string> {
    const connected = new Set<string>();
    for (const tab of this.services.listTabs()) {
      if (tab.kindId !== SSH_KIND_ID) continue;
      const parsed = sshTabStateSchema.safeParse(tab.instance?.serialize());
      if (!parsed.success || !('profileId' in parsed.data.target)) continue;
      const profileId = parsed.data.target.profileId;
      const connId = parsed.data.connectionId;
      if (statusOverride && connId === statusOverride.connectionId) {
        if (statusOverride.state === 'ready') connected.add(profileId);
        continue;
      }
      if (tab.instance?.remote?.() != null) connected.add(profileId);
    }
    return connected;
  }

  private updateStatusDots(statusOverride?: EventPayload<'ssh:status'>): void {
    if (this.disposed) return;
    const connected = this.connectedProfileIds(statusOverride);
    for (const dot of this.tree.querySelectorAll<HTMLElement>('.kd-status-dot[data-profile-id]')) {
      const id = dot.dataset['profileId'] ?? '';
      dot.dataset['state'] = connected.has(id) ? 'connected' : 'idle';
    }
  }

  private render(): void {
    const hadTreeFocus = this.tree.contains(this.host.ownerDocument.activeElement);
    const tree = buildSessionTree(this.profiles);
    // A folder starts open the first time it appears, so new and imported sessions are visible.
    for (const path of allFolderPaths(tree)) {
      if (this.seen.has(path)) continue;
      this.seen.add(path);
      this.expanded.add(path);
    }
    this.rows = visibleRows(tree, this.expanded);
    if (!this.rows.some((row) => rowKey(row.node) === this.selected)) {
      this.selected = this.rows[0] ? rowKey(this.rows[0].node) : null;
    }
    const connected = this.connectedProfileIds();
    this.empty.hidden = this.rows.length > 0;
    this.tree.hidden = this.rows.length === 0;
    this.tree.replaceChildren(...this.rows.map((row) => this.rowElement(row, connected)));
    this.updateButtons();
    if (hadTreeFocus) {
      if (this.rows.length > 0) this.tree.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
      else this.toolbar.querySelector<HTMLElement>('button:not(:disabled)')?.focus();
    }
  }

  private rowElement(row: TreeRow, connected: ReadonlySet<string>): HTMLLIElement {
    const key = rowKey(row.node);
    const item = el('li', {
      role: 'treeitem',
      class: 'kd-ssh-item',
      'data-key': key,
      'aria-level': String(row.level),
      'aria-posinset': String(row.position),
      'aria-setsize': String(row.setSize),
      'aria-selected': String(key === this.selected),
      tabindex: key === this.selected ? '0' : '-1',
    });
    item.style.paddingLeft = `${8 + (row.level - 1) * 14}px`;
    if (row.node.type === 'folder') {
      const folder = row.node;
      const open = this.expanded.has(folder.path);
      item.setAttribute('aria-expanded', String(open));
      const twisty = el('span', { class: 'kd-ssh-twisty', 'aria-hidden': 'true' });
      twisty.append(
        createIcon(open ? 'chevronDown' : 'chevronRight', { size: 16 }, this.host.ownerDocument),
      );
      item.append(twisty, el('span', { class: 'kd-ssh-item-name' }, folder.name));
      item.addEventListener('click', () => this.toggle(folder.path));
    } else {
      const { profile } = row.node;
      item.title = profileSummary(profile);
      const dot = el('span', {
        class: 'kd-status-dot',
        'data-profile-id': profile.id,
        'data-state': connected.has(profile.id) ? 'connected' : 'idle',
        'aria-hidden': 'true',
      });
      item.append(
        el('span', { class: 'kd-ssh-twisty', 'aria-hidden': 'true' }, dot),
        el('span', { class: 'kd-ssh-item-name' }, profile.name),
        el('span', { class: 'kd-ssh-item-detail' }, profileSummary(profile)),
      );
      item.setAttribute('aria-label', `${profile.name}, ${profileSummary(profile)}`);
      item.addEventListener('click', () => this.select(key, false));
      item.addEventListener('dblclick', () => this.activate(row));
    }
    return item;
  }

  private updateButtons(): void {
    const isProfile = this.selectedProfile() !== null;
    this.editButton.disabled = !isProfile;
    this.duplicateButton.disabled = !isProfile;
    this.deleteButton.disabled = !isProfile;
    const allButtons = [...this.toolbar.querySelectorAll<HTMLButtonElement>('button')];
    const currentTabStop = allButtons.find((btn) => btn.tabIndex === 0 && !btn.disabled);
    if (!currentTabStop) {
      const firstEnabled = allButtons.find((btn) => !btn.disabled);
      for (const btn of allButtons) btn.tabIndex = btn === firstEnabled ? 0 : -1;
    }
  }

  private onToolbarKeyDown(event: KeyboardEvent): void {
    const buttons = [...this.toolbar.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    if (buttons.length === 0) return;
    const doc = this.host.ownerDocument;
    const active = doc.activeElement;
    const currentIndex = buttons.findIndex((btn) => btn === active || btn === event.target);
    let nextIndex: number;
    switch (event.key) {
      case 'ArrowRight':
        nextIndex = currentIndex === -1 ? 0 : (currentIndex + 1) % buttons.length;
        break;
      case 'ArrowLeft':
        nextIndex =
          currentIndex === -1
            ? buttons.length - 1
            : (currentIndex - 1 + buttons.length) % buttons.length;
        break;
      case 'Home':
        nextIndex = 0;
        break;
      case 'End':
        nextIndex = buttons.length - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    const target = buttons[nextIndex];
    if (!target) return;
    for (const button of this.toolbar.querySelectorAll<HTMLButtonElement>('button')) {
      button.tabIndex = button === target ? 0 : -1;
    }
    target.focus();
  }

  private select(key: string, focus: boolean): void {
    this.selected = key;
    for (const item of this.tree.querySelectorAll<HTMLElement>('[role=treeitem]')) {
      const isSelected = item.dataset['key'] === key;
      item.setAttribute('aria-selected', String(isSelected));
      item.tabIndex = isSelected ? 0 : -1;
      if (isSelected && focus) item.focus();
    }
    this.updateButtons();
  }

  private activate(row: TreeRow): void {
    if (row.node.type === 'profile') {
      connectProfile(this.services, row.node.profile);
      return;
    }
    this.toggle(row.node.path);
  }

  private toggle(path: string, open?: boolean): void {
    const next = open ?? !this.expanded.has(path);
    if (next) this.expanded.add(path);
    else this.expanded.delete(path);
    this.render();
    this.select(`f:${path}`, true);
  }

  private editSelected(): void {
    const profile = this.selectedProfile();
    if (profile) editProfile(this.services, profile);
  }

  private async duplicateSelected(): Promise<void> {
    const profile = this.selectedProfile();
    if (!profile) return;
    await this.api.invoke('ssh:profiles:save', {
      profile: {
        ...profile,
        id: crypto.randomUUID(),
        name: copyName(
          profile.name,
          this.profiles.map((p) => p.name),
          this.t,
        ),
        hasPassword: false,
        hasPassphrase: false,
      },
    });
  }

  private async deleteSelected(): Promise<void> {
    const profile = this.selectedProfile();
    if (!profile) return;
    if (!(await confirmDelete(this.api, this.services, profile))) return;
    await this.api.invoke('ssh:profiles:delete', { id: profile.id });
  }

  private onKeyDown(event: KeyboardEvent): void {
    const index = this.rows.findIndex((row) => rowKey(row.node) === this.selected);
    const row = this.rows[index];
    if (!row) return;
    const move = (target: number): void => {
      const next = this.rows[Math.max(0, Math.min(this.rows.length - 1, target))];
      if (next) this.select(rowKey(next.node), true);
    };
    switch (event.key) {
      case 'ArrowDown':
        move(index + 1);
        break;
      case 'ArrowUp':
        move(index - 1);
        break;
      case 'Home':
        move(0);
        break;
      case 'End':
        move(this.rows.length - 1);
        break;
      case 'ArrowRight':
        if (row.node.type === 'folder') {
          if (!this.expanded.has(row.node.path)) this.toggle(row.node.path, true);
          else move(index + 1);
        }
        break;
      case 'ArrowLeft':
        if (row.node.type === 'folder' && this.expanded.has(row.node.path)) {
          this.toggle(row.node.path, false);
        } else {
          for (let i = index - 1; i >= 0; i -= 1) {
            if ((this.rows[i]?.level ?? 0) < row.level) {
              move(i);
              break;
            }
          }
        }
        break;
      case 'Enter':
        this.activate(row);
        break;
      case ' ':
        if (row.node.type === 'folder') this.toggle(row.node.path);
        break;
      case 'F2':
        this.editSelected();
        break;
      case 'Delete':
        this.run(this.deleteSelected());
        break;
      default:
        return;
    }
    event.preventDefault();
  }
}

export const sessionsView: SidebarView = {
  id: SESSIONS_VIEW_ID,
  titleKey: 'ssh:sessions',
  order: 30,
  render: (host, services, t) => new SessionsView(host, services, t),
};
