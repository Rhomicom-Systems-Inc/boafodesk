import type {
  BoafodeskApi,
  PreviewOpenResult,
  TabContext,
  TabInstance,
} from '@boafodesk/contracts';
import { remoteContentSetting } from './settings';
import { remoteContentAllowed, type HtmlPreviewState } from './state';
import './preview.css';

function boafodesk(): BoafodeskApi {
  return (window as unknown as { boafodesk: BoafodeskApi }).boafodesk;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  return parts[parts.length - 1] || path;
}

type Failure = Extract<PreviewOpenResult, { ok: false }>['reason'];

/** The tab instance plus the parts tests look at. */
export type HtmlPreviewInstance = TabInstance<HtmlPreviewState> & {
  /** Resolves when the first load has finished, whatever its result. For tests. */
  readonly ready: Promise<void>;
};

/**
 * Mounts an HTML preview tab. Main serves the page from a `kd-preview:` URL
 * that only this tab may load. The frame has an empty `sandbox` attribute, so
 * scripts, forms, popups and navigation of the window are all off.
 */
export function mountHtmlPreview(
  host: HTMLElement,
  state: HtmlPreviewState,
  context: TabContext,
): HtmlPreviewInstance {
  const { services, tabId } = context;
  const t = (key: string, values?: Record<string, string | number>): string =>
    context.t(`viewers:preview.${key}`, values);
  const api = boafodesk();
  const name = baseName(state.path);

  let allowRemote = state.allowRemote || remoteAlreadyAllowed();
  let url: string | null = null;
  let scope: 'folder' | 'file' = 'folder';
  let blockedUrl: string | null = null;
  let loadId = 0;
  let disposed = false;
  let closed = false;
  let watching = false;
  const unsubscribers: (() => void)[] = [];

  const root = document.createElement('div');
  root.className = 'kd-preview';
  const bar = document.createElement('div');
  bar.className = 'kd-preview-bar';
  bar.setAttribute('role', 'region');
  bar.setAttribute('aria-label', t('title'));
  const blockedBar = document.createElement('div');
  blockedBar.className = 'kd-preview-bar kd-preview-bar-alert';
  blockedBar.setAttribute('role', 'alert');
  blockedBar.hidden = true;
  const body = document.createElement('div');
  body.className = 'kd-preview-body';
  root.append(bar, blockedBar, body);
  host.append(root);

  const frame = document.createElement('iframe');
  frame.className = 'kd-preview-frame';
  // No allow tokens at all: scripts, forms, popups and top navigation stay off.
  frame.setAttribute('sandbox', '');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.setAttribute('title', t('frameTitle', { name }));
  frame.hidden = true;
  const message = document.createElement('div');
  message.className = 'kd-preview-message';
  message.setAttribute('role', 'status');
  message.textContent = t('loading');
  body.append(frame, message);

  function remoteAlreadyAllowed(): boolean {
    try {
      return remoteContentAllowed(
        services.settings.get<string[]>(remoteContentSetting.key),
        state.path,
      );
    } catch {
      // The setting is not registered: nothing is remembered.
      return false;
    }
  }

  function addText(parent: HTMLElement, text: string): void {
    const span = document.createElement('span');
    span.className = 'kd-preview-bar-text';
    span.textContent = text;
    parent.append(span);
  }

  function addButton(parent: HTMLElement, label: string, run: () => void): HTMLButtonElement {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', run);
    parent.append(button);
    return button;
  }

  function renderBar(): void {
    bar.textContent = '';
    const notes = [t('staticNote')];
    if (scope === 'file') notes.push(t('fileScopeNote'));
    notes.push(allowRemote ? t('remoteAllowedNote') : t('remoteBlockedNote'));
    addText(bar, notes.join(' '));
    if (!allowRemote) addButton(bar, t('allowRemote'), allowRemoteContent);
  }

  function renderBlocked(): void {
    blockedBar.textContent = '';
    blockedBar.hidden = blockedUrl === null;
    if (blockedUrl === null) return;
    const target = blockedUrl;
    addText(blockedBar, t('blockedLink', { url: target }));
    // Only this click opens the address. window.open ends in the app's safe external opener.
    addButton(blockedBar, t('openInBrowser'), () => {
      blockedUrl = null;
      renderBlocked();
      window.open(target);
    });
  }

  function showMessage(text: string, alert: boolean): void {
    frame.hidden = true;
    message.hidden = false;
    message.setAttribute('role', alert ? 'alert' : 'status');
    message.textContent = text;
  }

  function showFrame(next: string): void {
    message.hidden = true;
    frame.hidden = false;
    // Setting the same address again loads it again, which is how a saved change shows.
    frame.src = next;
  }

  function failureText(reason: Failure): string {
    if (reason === 'too-large') return t('tooLarge');
    if (reason === 'not-html') return t('notHtml');
    return t('missing');
  }

  /** Asks main for a token and shows the page. */
  async function open(): Promise<void> {
    const mine = ++loadId;
    let result: PreviewOpenResult;
    try {
      result = await api.invoke('viewer:preview:open', { tabId, path: state.path, allowRemote });
    } catch (error) {
      if (mine === loadId && !disposed) {
        url = null;
        showMessage(t('openFailed', { message: errorMessage(error) }), true);
      }
      return;
    }
    // A tab disposed meanwhile already sent its close, which main handles after this open.
    if (disposed || mine !== loadId) return;
    if (!result.ok) {
      url = null;
      showMessage(failureText(result.reason), true);
      return;
    }
    url = result.url;
    scope = result.scope;
    renderBar();
    showFrame(result.url);
  }

  function reload(): void {
    if (disposed) return;
    blockedUrl = null;
    renderBlocked();
    // Ask main again: a folder added since the last load widens the scope.
    void open();
  }

  function allowRemoteContent(): void {
    allowRemote = true;
    renderBar();
    context.stateChanged();
    void open();
    let allowed: readonly string[];
    try {
      allowed = services.settings.get<string[]>(remoteContentSetting.key);
    } catch {
      // The setting is not registered: the choice lasts for this tab only.
      return;
    }
    if (remoteContentAllowed(allowed, state.path)) return;
    services.settings
      .set(remoteContentSetting.key, [...allowed, state.path])
      .catch((error: unknown) =>
        services.showStatus(t('settingFailed', { message: errorMessage(error) })),
      );
  }

  function forget(): void {
    if (closed) return;
    closed = true;
    api.invoke('viewer:preview:close', { tabId }).catch((error: unknown) => {
      console.error('Could not end the preview:', error);
    });
  }

  function startWatching(): void {
    unsubscribers.push(
      api.on('file:changed', (change) => {
        if (change.path !== state.path) return;
        if (change.change === 'deleted') {
          url = null;
          showMessage(t('missing'), true);
          return;
        }
        reload();
      }),
      api.on('viewer:preview:blocked', (event) => {
        if (event.tabId !== tabId) return;
        blockedUrl = event.url;
        renderBlocked();
        // The window's frame-src stops the load before main sees it, so the frame
        // shows an error page. Load the page again.
        if (url !== null) showFrame(url);
      }),
    );
    api
      .invoke('file:watch', { path: state.path })
      .then(() => {
        watching = true;
        if (disposed) stopWatching();
      })
      .catch((error: unknown) => {
        services.showStatus(t('watchFailed', { name, message: errorMessage(error) }));
      });
  }

  function stopWatching(): void {
    if (!watching) return;
    watching = false;
    api.invoke('file:unwatch', { path: state.path }).catch((error: unknown) => {
      console.error('Could not stop watching a file:', error);
    });
  }

  renderBar();
  context.setTitle(name);
  startWatching();
  const ready = open();

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    for (const off of unsubscribers) off();
    stopWatching();
    // A move to another window disposes the tab too, and the new window asks for its own token.
    forget();
    root.remove();
  }

  return {
    ready,
    serialize: () => ({ path: state.path, allowRemote }),
    dispose,
    close: () => {
      forget();
      dispose();
    },
    focus: () => frame.focus(),
    getPath: () => state.path,
  };
}
