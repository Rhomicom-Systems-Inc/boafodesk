import {
  openAddress,
  type ActiveForward,
  type ForwardLink,
  type ContextMenuRequest,
  type ContextMenuResult,
  type CreateTerminalView,
  type EventChannel,
  type EventPayload,
  type HostKeyMismatch,
  type BoafodeskApi,
  type RemoteTabInfo,
  type SshConnectionState,
  type SshPrompt,
  type TabContext,
  type TabInstance,
  type TabKind,
} from '@boafodesk/contracts';
import { el, errorText, boafodesk, trapTabKey } from './dom';
import { createForwardForm, describeForward } from './forwards';
import { createPromptForm } from './prompt-form';
import { formatHostTarget } from './quick-connect';
import { remoteCdCommand } from './remote-cd';
import { autoReconnectSetting } from './settings';
import {
  createSshTabState,
  restoreSshTabState,
  sshTabStateSchema,
  type SshTabState,
} from './tab-state';
import './ssh.css';

export const SSH_KIND_ID = 'ssh';
/** The SFTP sidebar view's id, registered by packages/transfer. */
const SFTP_VIEW_ID = 'transfer.sftp';

type ConnectionEvent = 'ssh:data' | 'ssh:status' | 'ssh:prompt' | 'ssh:forwards';

interface QueuedPrompt {
  readonly promptId: string;
  readonly prompt: SshPrompt;
}

type Overlay =
  | { readonly kind: 'confirm' }
  | { readonly kind: 'mismatch'; readonly mismatch: HostKeyMismatch }
  | {
      readonly kind: 'placeholder';
      readonly reason: 'detached' | 'ended';
      readonly message?: string;
    };

function hostPartOf(state: SshTabState): string {
  return 'host' in state.target ? formatHostTarget(state.target) : '';
}

export function mountSshTab(
  host: HTMLElement,
  initial: SshTabState,
  context: TabContext,
  createView: CreateTerminalView,
  api: BoafodeskApi = boafodesk(),
): TabInstance<SshTabState> {
  const t = (key: string, values?: Record<string, string | number>): string =>
    context.t(`ssh:${key}`, values);
  const state: SshTabState = { ...initial };

  let connectionId: string | undefined = initial.connectionId;
  let status: SshConnectionState | 'idle' = 'idle';
  let hop: string | undefined;
  let phase: 'attaching' | 'connecting' | null = null;
  let disposed = false;
  let closeRequested = false;
  let cwd: string | null = null;
  let overlay: Overlay | null = null;
  const forwardError = el('p', { class: 'kd-ssh-error', role: 'alert' });
  let forwardsOpen = false;
  let forwards: readonly ActiveForward[] = [];
  const prompts: QueuedPrompt[] = [];
  const cwdListeners = new Set<(folder: string) => void>();
  const buffered: { channel: ConnectionEvent; run: () => void }[] = [];

  // ---- DOM ----
  const root = el('div', { class: 'kd-ssh' });
  const toolbar = el('div', {
    class: 'kd-ssh-toolbar',
    role: 'toolbar',
    'aria-label': t('toolbar'),
  });
  const statusText = el('span', { class: 'kd-ssh-status', role: 'status' });
  const forwardsId = `kd-ssh-forwards-${context.tabId}`;
  const forwardsButton = el(
    'button',
    {
      type: 'button',
      class: 'kd-ssh-button',
      'aria-expanded': 'false',
      'aria-controls': forwardsId,
    },
    t('forwards'),
  );
  const filesButton = el('button', { type: 'button', class: 'kd-ssh-button' }, t('browseFiles'));
  // The SFTP sidebar view (packages/transfer) browses this tab's own connection.
  filesButton.addEventListener('click', () => context.services.showSidebarView(SFTP_VIEW_ID));
  toolbar.append(statusText, forwardsButton, filesButton);
  const forwardsPanel = el('div', {
    id: forwardsId,
    class: 'kd-ssh-forwards',
    role: 'region',
    'aria-label': t('forwards'),
  });
  forwardsPanel.hidden = true;
  const screen = el('div', { class: 'kd-ssh-screen' });
  const overlayHost = el('div', { class: 'kd-ssh-overlay' });
  overlayHost.hidden = true;
  root.append(toolbar, forwardsPanel, screen, overlayHost);
  host.append(root);

  // ---- Helpers ----
  const baseTitle = (): string => state.title || hostPartOf(state) || t('tabTitle');

  const updateTitle = (): void => {
    const label = status === 'idle' || status === 'ready' ? '' : t(`state.${status}`);
    context.setTitle(
      label ? t('titleWithState', { title: baseTitle(), state: label }) : baseTitle(),
    );
    statusText.dataset['state'] = status;
    statusText.textContent =
      status === 'idle'
        ? ''
        : hop && (status === 'connecting' || status === 'authenticating')
          ? t('statusLineHop', { state: t(`statusBadge.${status}`), hop })
          : t(`statusBadge.${status}`);
  };

  const view = createView(screen, {
    onInput(data) {
      if (!connectionId || status !== 'ready') return;
      api.invoke('ssh:write', { connectionId, data }).catch(reportError);
    },
    onResize(cols, rows) {
      if (!connectionId || status !== 'ready') return;
      api.invoke('ssh:resize', { connectionId, cols, rows }).catch(reportError);
    },
    onCwd(folder) {
      cwd = folder;
      for (const listener of [...cwdListeners]) listener(folder);
    },
  });

  function reportError(error: unknown): void {
    if (!disposed) view.notice(t('error', { message: errorText(error) }));
  }

  const setConnectionId = (id: string | undefined): void => {
    connectionId = id;
    if (id === undefined) delete state.connectionId;
    else state.connectionId = id;
    context.stateChanged();
  };

  // ---- Overlay: prompt form, host key warning, reconnect placeholder ----
  function renderOverlay(): void {
    overlayHost.replaceChildren();
    let focus: (() => void) | null = null;
    const current = prompts[0];
    if (overlay?.kind === 'mismatch') {
      const panel = mismatchPanel(overlay.mismatch);
      overlayHost.append(panel.element);
      focus = panel.focus;
    } else if (current) {
      const form = createPromptForm(current.prompt, t, (result) => {
        const id = connectionId;
        prompts.shift();
        renderOverlay();
        if (!id) return;
        api
          .invoke('ssh:answer', { connectionId: id, promptId: current.promptId, answer: result })
          .catch(reportError);
      });
      overlayHost.append(form.element);
      focus = form.focus;
    } else if (overlay?.kind === 'confirm') {
      const panel = confirmPanel();
      overlayHost.append(panel.element);
      focus = panel.focus;
    } else if (overlay?.kind === 'placeholder') {
      const panel = placeholderPanel(overlay);
      overlayHost.append(panel.element);
      focus = panel.focus;
    }
    overlayHost.hidden = overlayHost.childElementCount === 0;
    root.classList.toggle('kd-ssh-has-overlay', !overlayHost.hidden);
    if (focus) focus();
    else view.focus();
  }

  function reconnectButton(): HTMLButtonElement {
    const button = el(
      'button',
      { type: 'button', class: 'kd-ssh-button kd-ssh-primary' },
      t('reconnect'),
    );
    button.addEventListener('click', () => reconnect());
    return button;
  }

  function placeholderPanel(shown: Extract<Overlay, { kind: 'placeholder' }>) {
    const titleId = `kd-ssh-ph-${context.tabId}`;
    const element = el('div', {
      class: 'kd-ssh-panel',
      role: 'region',
      'aria-labelledby': titleId,
    });
    const body = el('div', { class: 'kd-ssh-panel-body' });
    body.append(
      el('p', {}, shown.reason === 'detached' ? t('placeholderDetached') : t('placeholderEnded')),
      el('p', { class: 'kd-ssh-mono' }, baseTitle()),
    );
    if (shown.message) body.append(el('p', { class: 'kd-ssh-error' }, shown.message));
    const button = reconnectButton();
    element.append(
      el('h2', { id: titleId, class: 'kd-ssh-panel-title' }, t('placeholderTitle')),
      body,
      el('div', { class: 'kd-ssh-panel-buttons' }, button),
    );
    return { element, focus: () => button.focus() };
  }

  /** Shown for a tab opened from an address: nothing is sent before Connect. */
  function confirmPanel() {
    const titleId = `kd-ssh-confirm-${context.tabId}`;
    const element = el('div', {
      class: 'kd-ssh-panel',
      role: 'region',
      'aria-labelledby': titleId,
    });
    const button = el(
      'button',
      { type: 'button', class: 'kd-ssh-button kd-ssh-primary' },
      t('confirmConnect'),
    );
    button.addEventListener('click', () => {
      delete state.confirm;
      context.stateChanged();
      overlay = null;
      renderOverlay();
      connect().catch(reportError);
    });
    element.append(
      el('h2', { id: titleId, class: 'kd-ssh-panel-title' }, t('confirmTitle')),
      el(
        'div',
        { class: 'kd-ssh-panel-body' },
        el('p', { class: 'kd-ssh-mono' }, hostPartOf(state)),
        el('p', {}, t('confirmBody')),
      ),
      el('div', { class: 'kd-ssh-panel-buttons' }, button),
    );
    return { element, focus: () => button.focus() };
  }

  function mismatchPanel(mismatch: HostKeyMismatch) {
    const titleId = `kd-ssh-mm-${context.tabId}`;
    const bodyId = `kd-ssh-mm-body-${context.tabId}`;
    const element = el('div', {
      class: 'kd-ssh-panel kd-ssh-danger',
      role: 'alertdialog',
      'aria-modal': 'true',
      'aria-labelledby': titleId,
      'aria-describedby': bodyId,
    });
    const revoked = mismatch.reason === 'revoked';
    const body = el(
      'div',
      { id: bodyId, class: 'kd-ssh-panel-body' },
      el(
        'p',
        {},
        revoked
          ? t('mismatchRevoked', { hop: mismatch.hop })
          : t('mismatchChanged', { hop: mismatch.hop }),
      ),
      el('p', {}, t('mismatchRefused')),
      el(
        'dl',
        { class: 'kd-ssh-facts' },
        el('dt', {}, t('promptKeyType')),
        el('dd', {}, mismatch.keyType),
        el('dt', {}, t('mismatchServerKey')),
        el('dd', { class: 'kd-ssh-mono' }, mismatch.fingerprint),
        el('dt', {}, t('mismatchKnownKey')),
        el('dd', { class: 'kd-ssh-mono' }, mismatch.knownFingerprint ?? t('mismatchNoKnownKey')),
        el('dt', {}, t('mismatchFile')),
        el('dd', { class: 'kd-ssh-mono' }, `${mismatch.file}:${mismatch.line}`),
      ),
      el('p', {}, t('mismatchFix', { line: mismatch.line, file: mismatch.file })),
      el(
        'p',
        {},
        t('mismatchFixOwn', { command: context.services.translate('ssh:cmdForgetHostKey') }),
      ),
    );
    const forget = el('button', { type: 'button', class: 'kd-ssh-button' }, t('mismatchForget'));
    forget.addEventListener('click', () => {
      context.services.runCommand('ssh.forgetHostKey').catch(reportError);
    });
    const retry = reconnectButton();
    element.append(
      el('h2', { id: titleId, class: 'kd-ssh-panel-title' }, t('mismatchTitle')),
      body,
      el('div', { class: 'kd-ssh-panel-buttons' }, forget, retry),
    );
    element.addEventListener('keydown', (event) => trapTabKey(element, event));
    return { element, focus: () => forget.focus() };
  }

  // ---- Status ----
  function applyStatus(
    payload: {
      state: SshConnectionState;
      hop?: string;
      message?: string;
      hostKeyMismatch?: HostKeyMismatch;
    },
    quiet: boolean,
  ): void {
    status = payload.state;
    hop = payload.hop;
    updateTitle();
    if (payload.hostKeyMismatch) {
      prompts.length = 0;
      overlay = { kind: 'mismatch', mismatch: payload.hostKeyMismatch };
      if (!quiet) view.notice(t('noticeMismatch', { hop: payload.hostKeyMismatch.hop }));
      renderOverlay();
      return;
    }
    if (!quiet) {
      switch (payload.state) {
        case 'connecting':
          view.notice(t('noticeConnecting'));
          break;
        case 'authenticating':
          // A message is a key problem, such as an unreadable key file.
          view.notice(
            payload.message ??
              (payload.hop
                ? t('noticeAuthenticatingHop', { hop: payload.hop })
                : t('noticeAuthenticating')),
          );
          break;
        case 'ready':
          view.notice(t('noticeReady'));
          break;
        case 'closed':
          view.notice(t('noticeClosed'));
          break;
        case 'error':
          view.notice(t('noticeError', { message: payload.message ?? t('unknownError') }));
          break;
      }
    }
    if (payload.state === 'closed' || payload.state === 'error') {
      prompts.length = 0;
      if (overlay?.kind !== 'mismatch') {
        overlay = {
          kind: 'placeholder',
          reason: 'ended',
          ...(payload.state === 'error' && payload.message ? { message: payload.message } : {}),
        };
      }
      renderOverlay();
    } else if (payload.state === 'ready') {
      overlay = null;
      renderOverlay();
      sendSize();
      sendStartFolder();
    }
  }

  function sendSize(): void {
    if (!connectionId || status !== 'ready') return;
    api.invoke('ssh:resize', { connectionId, cols: view.cols, rows: view.rows }).catch(reportError);
  }

  /** Changes a duplicate tab's new shell into the folder the original reported, once. */
  function sendStartFolder(): void {
    const folder = state.startFolder;
    if (!folder || !connectionId) return;
    delete state.startFolder;
    context.stateChanged();
    const command = remoteCdCommand(folder);
    if (!command) {
      view.notice(t('noticeFolderSkipped'));
      return;
    }
    api.invoke('ssh:write', { connectionId, data: command }).catch(reportError);
  }

  function enqueuePrompt(queued: QueuedPrompt): void {
    if (prompts.some((existing) => existing.promptId === queued.promptId)) return;
    prompts.push(queued);
    if (prompts.length === 1) renderOverlay();
  }

  // ---- Events from main ----
  const subscriptions: (() => void)[] = [
    context.services.onActiveTabChange((active) => {
      if (!disposed && active?.tabId === context.tabId) view.redraw();
    }),
  ];

  function listen<C extends ConnectionEvent>(
    channel: C,
    handler: (payload: EventPayload<C>) => void,
  ): void {
    subscriptions.push(
      api.on(
        channel as EventChannel,
        ((payload: EventPayload<C>) => {
          if (phase !== null) {
            buffered.push({
              channel,
              run: () => {
                if (payload.connectionId === connectionId) handler(payload);
              },
            });
            return;
          }
          if (payload.connectionId === connectionId) handler(payload);
        }) as never,
      ),
    );
  }

  listen('ssh:data', (payload) => view.write(payload.data));
  listen('ssh:status', (payload) => applyStatus(payload, false));
  listen('ssh:prompt', (payload) =>
    enqueuePrompt({ promptId: payload.promptId, prompt: payload.prompt }),
  );
  listen('ssh:forwards', (payload) => {
    forwards = payload.forwards;
    renderForwards();
  });

  function finishPhase(replayData: boolean): void {
    phase = null;
    const pending = buffered.splice(0);
    for (const entry of pending) {
      if (entry.channel === 'ssh:data' && !replayData) continue;
      entry.run();
    }
  }

  // ---- Connect, attach, reconnect ----
  function autoReconnect(): boolean {
    try {
      return context.services.settings.get<boolean>(autoReconnectSetting.key) === true;
    } catch {
      return false;
    }
  }

  async function connect(): Promise<void> {
    view.fit();
    phase = 'connecting';
    status = 'connecting';
    hop = undefined;
    updateTitle();
    try {
      const result = await api.invoke('ssh:connect', {
        target: state.target,
        cols: view.cols,
        rows: view.rows,
        ...(state.skipForwards ? { forwards: false } : {}),
      });
      setConnectionId(result.connectionId);
      state.title = result.title;
      context.stateChanged();
      if (closeRequested) {
        phase = null;
        await api.invoke('ssh:disconnect', { connectionId: result.connectionId });
        return;
      }
      if (disposed) {
        phase = null;
        return;
      }
      updateTitle();
      finishPhase(true);
    } catch (error) {
      phase = null;
      buffered.length = 0;
      if (disposed) return;
      applyStatus({ state: 'error', message: errorText(error) }, false);
    }
  }

  async function attach(id: string): Promise<boolean> {
    phase = 'attaching';
    try {
      const result = await api.invoke('ssh:attach', { connectionId: id });
      if (disposed) {
        phase = null;
        return true;
      }
      if (!result) {
        phase = null;
        buffered.length = 0;
        return false;
      }
      view.write(result.scrollback);
      if (result.pendingPrompt) enqueuePrompt(result.pendingPrompt);
      applyStatus({ state: result.state }, true);
      finishPhase(false);
      return true;
    } catch (error) {
      phase = null;
      buffered.length = 0;
      reportError(error);
      return true;
    }
  }

  function reconnect(): void {
    if (disposed) return;
    overlay = null;
    prompts.length = 0;
    forwards = [];
    cwd = null;
    renderForwards();
    setConnectionId(undefined);
    renderOverlay();
    view.clear();
    connect().catch(reportError);
  }

  async function start(): Promise<void> {
    view.fit();
    if (connectionId) {
      const attached = await attach(connectionId);
      if (attached || disposed) return;
      if (!autoReconnect()) {
        // The saved state keeps the old id, so the next restore shows this
        // placeholder again instead of treating the tab as new and connecting.
        connectionId = undefined;
        overlay = { kind: 'placeholder', reason: 'detached' };
        updateTitle();
        renderOverlay();
        return;
      }
      setConnectionId(undefined);
    }
    if (state.confirm) {
      overlay = { kind: 'confirm' };
      renderOverlay();
      return;
    }
    await connect();
  }

  // ---- Forwards ----
  function renderForwards(): void {
    forwardsPanel.replaceChildren();
    if (!forwardsOpen) return;
    const list = el('ul', { class: 'kd-ssh-forward-list', 'aria-label': t('forwardsActive') });
    const active = forwards.filter((forward) => forward.state !== 'stopped');
    for (const forward of active) {
      const text = describeForward(forward.spec, t);
      const port =
        forward.boundPort !== null ? t('forwardBoundPort', { port: forward.boundPort }) : '';
      const stateText = forward.error
        ? t('forwardError', { message: forward.error })
        : t(`forwardState.${forward.state}`);
      const stop = el('button', { type: 'button', class: 'kd-ssh-button' }, t('forwardStop'));
      stop.setAttribute('aria-label', t('forwardStopLabel', { forward: text }));
      stop.addEventListener('click', () => {
        if (!connectionId) return;
        api
          .invoke('ssh:forward:stop', { connectionId, forwardId: forward.forwardId })
          .then(refreshForwards)
          .catch(reportForwardError);
      });
      list.append(
        el(
          'li',
          { class: 'kd-ssh-forward-item' },
          el('span', {}, `${text} ${port} (${stateText})`.replace(/ +/g, ' ')),
          ...forwardActions(forward, text),
          stop,
        ),
      );
    }
    forwardsPanel.append(
      active.length > 0 ? list : el('p', { class: 'kd-ssh-muted' }, t('forwardsNone')),
      createForwardForm(t, (spec) => {
        if (!connectionId) return;
        api
          .invoke('ssh:forward:start', { connectionId, spec })
          .then(refreshForwards)
          .catch(reportForwardError);
      }).element,
      forwardError,
    );
  }
  /** Open in API client and Open in browser for a local forward, Copy SOCKS address for a dynamic one. */
  function forwardActions(forward: ActiveForward, text: string): HTMLButtonElement[] {
    if (forward.state !== 'listening' || forward.spec.type === 'remote') return [];
    const action = (key: string, run: (link: ForwardLink) => Promise<unknown> | void) => {
      const button = el('button', { type: 'button', class: 'kd-ssh-button' }, t(key));
      button.setAttribute('aria-label', t(`${key}Label`, { forward: text }));
      button.addEventListener('click', () => {
        if (!connectionId) return;
        // Main builds the address from its own forward table; only the ids go there.
        api
          .invoke('ssh:forward:link', { connectionId, forwardId: forward.forwardId })
          .then(run)
          .catch(reportForwardError);
      });
      return button;
    };
    if (forward.spec.type === 'dynamic') {
      return [
        action('forwardCopySocks', async (link) => {
          await api.invoke('clipboard:writeText', { text: link.text });
          context.services.showStatus(t('forwardCopied', { address: link.text }));
        }),
      ];
    }
    return [
      action('forwardOpenApi', (link) =>
        openAddress(context.services, api, { text: link.text, remember: false }),
      ),
      action('forwardOpenBrowser', (link) => {
        window.open(link.text, '_blank', 'noopener,noreferrer');
      }),
    ];
  }

  function reportForwardError(error: unknown): void {
    forwardError.textContent = t('forwardFailed', { message: errorText(error) });
  }

  async function refreshForwards(): Promise<void> {
    if (!connectionId) return;
    forwards = await api.invoke('ssh:forward:list', { connectionId });
    forwardError.textContent = '';
    renderForwards();
  }

  forwardsButton.addEventListener('click', () => {
    forwardsOpen = !forwardsOpen;
    forwardsPanel.hidden = !forwardsOpen;
    forwardsButton.setAttribute('aria-expanded', String(forwardsOpen));
    renderForwards();
    if (forwardsOpen) refreshForwards().catch(reportForwardError);
    else view.focus();
  });

  // ---- Sizing ----
  const observer = new ResizeObserver(() => {
    if (!disposed) view.fit();
  });
  observer.observe(screen);

  // ---- Remote info for the SFTP sidebar ----
  const remoteInfo: RemoteTabInfo = {
    get connectionId() {
      return connectionId ?? '';
    },
    cwd: () => cwd,
    onCwdChange(listener) {
      cwdListeners.add(listener);
      return () => cwdListeners.delete(listener);
    },
    sendText(text) {
      if (!connectionId) return;
      api.invoke('ssh:write', { connectionId, data: text }).catch(reportError);
    },
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    observer.disconnect();
    for (const off of subscriptions) off();
    cwdListeners.clear();
    view.dispose();
    root.remove();
  };

  updateTitle();
  start().catch(reportError);

  return {
    serialize: () => sshTabStateSchema.parse(state),
    dispose,
    close() {
      const id = connectionId;
      closeRequested = true;
      dispose();
      if (id) {
        api.invoke('ssh:disconnect', { connectionId: id }).catch((error: unknown) => {
          console.error('Could not end SSH connection:', error);
        });
      }
    },
    focus() {
      const target = overlayHost.hidden
        ? null
        : overlayHost.querySelector<HTMLElement>('input, button');
      if (target) target.focus();
      else view.focus();
    },
    layout: () => view.fit(),
    remote: () => (status === 'ready' && connectionId ? remoteInfo : null),
    closeRisks: () =>
      status === 'ready' && connectionId
        ? [{ kind: 'ssh', label: t('closeRiskConnected', { title: baseTitle() }) }]
        : [],
    // A new connection to the same target, so each tab lives and ends on its own.
    // The profile's forwards stay with the original, which holds their ports.
    duplicate: (): Promise<Partial<SshTabState>> =>
      Promise.resolve({
        target: state.target,
        title: state.title,
        skipForwards: true,
        ...(state.confirm ? { confirm: true } : {}),
        ...(cwd && cwd.length <= 4096 ? { startFolder: cwd } : {}),
      }),
  };
}

/** The terminal view's right-click menu, or undefined where the point is not in the terminal. */
export type TerminalMenu = (request: ContextMenuRequest) => ContextMenuResult | undefined;

/**
 * Builds the 'ssh' tab kind. The terminal view factory and its menu are
 * parameters so tests can fake them. Outside the terminal, text fields get
 * the edit menu and the rest of the tab shows none.
 */
export function createSshTabKind(
  createView: CreateTerminalView,
  terminalMenu: TerminalMenu = () => undefined,
): TabKind<SshTabState> {
  return {
    id: SSH_KIND_ID,
    titleKey: 'ssh:tabTitle',
    stateSchema: sshTabStateSchema,
    create: createSshTabState,
    restore: restoreSshTabState,
    render: (host, state, context) => ({
      ...mountSshTab(host, state, context, createView),
      contextMenu: (request) =>
        terminalMenu(request) ?? (request.target?.closest('input, textarea') ? 'edit' : null),
    }),
  };
}
