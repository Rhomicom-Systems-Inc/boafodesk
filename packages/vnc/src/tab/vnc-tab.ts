import '../novnc-types';
import {
  listenForPorts,
  type BoafodeskApi,
  type ConnectSshWithoutShell,
  type EventPayload,
  type PortPayload,
  type TabContext,
  type TabInstance,
  type CloseRisk,
  type TabKind,
  VNC_CLIPBOARD_MAX,
  type VncPrompt,
  type VncProfile,
  type VncSessionOptions,
  type VncTarget,
} from '@boafodesk/contracts';
import type { RfbChannel, RfbOptions } from '@novnc/novnc';
import { ConnectForm } from './connect-form';
import { upgradeDotCursor } from './cursor';
import { button, el, errorText, setPressed, toggleButton } from './dom';
import { PortChannel } from './port-channel';
import { showPasswordPrompt } from './prompt-form';
import { guardFramebufferSize } from './size-guard';
import { routeOf, targetLabel } from './target';
import {
  createVncTabState,
  restoreVncTabState,
  vncTabStateSchema,
  type VncTabState,
} from './tab-state';
import '@boafodesk/ui/primitives.css';
import '../vnc.css';

export const VNC_KIND_ID = 'vnc';

/** The part of noVNC's RFB class the tab uses. Tests pass a fake. */
export interface RfbLike extends EventTarget {
  viewOnly: boolean;
  showDotCursor: boolean;
  scaleViewport: boolean;
  resizeSession: boolean;
  disconnect(): void;
  sendCtrlAltDel(): void;
  clipboardPasteFrom(text: string): void;
  focus(): void;
}
export type RfbConstructor = new (
  target: HTMLElement,
  channel: RfbChannel,
  options?: RfbOptions,
) => RfbLike;

export interface VncTabDeps {
  readonly connectSsh: ConnectSshWithoutShell;
  readonly api?: () => BoafodeskApi;
  /** Loads noVNC. The default is a dynamic import, so the code loads only when a VNC tab connects. */
  readonly loadRfb?: () => Promise<RfbConstructor>;
  /** Calls the listener with each session port main sends to this window. */
  readonly listenPorts?: (
    listener: (payload: PortPayload<'vnc:port'>, port: MessagePort) => void,
  ) => () => void;
  /** Reads this computer's clipboard for a session. Null when main does not allow it. */
  readonly readClipboard?: (sessionId: string) => Promise<string | null>;
  readonly writeClipboard?: (sessionId: string, text: string) => Promise<void>;
}

const defaultLoadRfb = async (): Promise<RfbConstructor> =>
  upgradeDotCursor(
    guardFramebufferSize((await import('@novnc/novnc')).default as unknown as RfbConstructor),
  );

export function createVncTabKind(deps: VncTabDeps): TabKind<VncTabState> {
  return {
    id: VNC_KIND_ID,
    titleKey: 'vnc:tabTitle',
    stateSchema: vncTabStateSchema,
    create: createVncTabState,
    restore: restoreVncTabState,
    render(host, state, context) {
      return new VncTab(host, state, context, deps);
    },
  };
}

type Phase = 'form' | 'connecting' | 'session' | 'ended';

interface SessionView {
  readonly status: HTMLElement;
  readonly promptHost: HTMLElement;
  readonly screen: HTMLElement;
  readonly control: HTMLButtonElement;
  readonly scale: HTMLButtonElement;
  readonly ctrlAltDel: HTMLButtonElement;
  readonly sendClipboard: HTMLButtonElement;
  readonly receiveClipboard: HTMLButtonElement;
  readonly all: readonly HTMLButtonElement[];
}

/**
 * A tab with a remote desktop. Main holds the session and its sign-in. The
 * tab gets a MessagePort with the already signed-in RFB stream and gives it to
 * noVNC through a WebSocket-shaped channel. Only close() ends the session, so
 * the tab can move to another window: the new window attaches and gets a new
 * port.
 */
class VncTab implements TabInstance<VncTabState> {
  private readonly root: HTMLElement;
  private readonly t: TabContext['t'];
  private readonly api: BoafodeskApi;
  private state: VncTabState;
  private phase: Phase = 'form';
  private disposed = false;
  private sessionId: string | null = null;
  private options: VncSessionOptions = { viewOnly: true, clipboardToServer: false };
  private receiveClipboard = false;
  private ready = false;
  private desktopName: string | undefined;
  private title = '';
  private lastSent = '';
  private abort: AbortController | null = null;
  private busy = false;
  private view: SessionView | null = null;
  private form: ConnectForm | null = null;
  private rfb: RfbLike | null = null;
  private portSeq = 0;
  private hidePrompt: (() => void) | null = null;
  private focusTarget: (() => void) | null = null;
  /** Events and ports that arrive before vnc:connect has returned the session id. */
  private collecting = false;
  private early: (() => void)[] = [];
  private earlyPorts: { sessionId: string; port: MessagePort }[] = [];
  private readonly tabCleanup: (() => void)[] = [];

  constructor(
    host: HTMLElement,
    state: VncTabState,
    private readonly context: TabContext,
    private readonly deps: VncTabDeps,
  ) {
    this.t = context.t;
    this.api = (deps.api ?? defaultApi)();
    this.state = { ...state };
    this.root = el('div', { class: 'kd-vnc' });
    host.append(this.root);

    const listen =
      deps.listenPorts ??
      ((listener) =>
        listenForPorts(window, 'vnc:port', (payload, port) => listener(payload, port)));
    const onFocus = (): void => this.syncClipboard();
    window.addEventListener('focus', onFocus);
    this.root.addEventListener('focusin', onFocus);
    this.tabCleanup.push(
      this.api.on('vnc:status', (payload) =>
        this.route(payload.sessionId, () => this.onStatus(payload)),
      ),
      this.api.on('vnc:prompt', (payload) =>
        this.route(payload.sessionId, () => this.onPrompt(payload)),
      ),
      listen((payload, port) => this.onPort(payload.sessionId, port)),
      this.context.services.onActiveTabChange((active) => {
        if (active?.tabId !== this.context.tabId) this.hideFallbackCursor();
      }),
      () => window.removeEventListener('focus', onFocus),
      () => this.root.removeEventListener('focusin', onFocus),
    );

    if (state.sessionId !== undefined) void this.attach(state.sessionId);
    else if (state.connect && state.target) {
      this.update({ connect: undefined });
      void this.connect(state.target);
    } else this.showForm();
  }

  serialize(): VncTabState {
    return { ...this.state };
  }

  focus(): void {
    this.focusTarget?.();
    this.syncClipboard();
  }

  async close(): Promise<void> {
    this.abort?.abort();
    const id = this.sessionId;
    if (id === null) return;
    this.sessionId = null;
    try {
      await this.api.invoke('vnc:disconnect', { sessionId: id });
    } catch {
      // The session ended on its own meanwhile, so there is nothing left to close.
    }
  }

  /** A live session ends when the tab closes. */
  closeRisks(): readonly CloseRisk[] {
    if (this.phase !== 'session' || !this.ready) return [];
    return [
      {
        kind: 'ssh',
        label: this.t('closeRiskConnected', {
          title: this.title !== '' ? this.title : this.t('tabTitle'),
        }),
      },
    ];
  }

  dispose(): void {
    this.disposed = true;
    // A connection still asking SSH questions shows them in this tab, so it cannot move with it.
    if (this.phase === 'connecting') this.abort?.abort();
    this.teardownRfb();
    this.hidePrompt?.();
    this.hidePrompt = null;
    this.form?.dispose();
    this.form = null;
    for (const stop of this.tabCleanup.splice(0)) stop();
    for (const { port } of this.earlyPorts.splice(0)) port.close();
    this.root.remove();
  }

  private update(next: Partial<VncTabState>): void {
    this.state = { ...this.state, ...next };
    this.context.stateChanged();
  }

  private clearScreen(): void {
    this.hidePrompt?.();
    this.hidePrompt = null;
    this.form?.dispose();
    this.form = null;
    this.view = null;
    this.focusTarget = null;
    this.root.replaceChildren();
  }

  // ---- Routing of events and ports ----

  private route(sessionId: string, handle: () => void): void {
    if (this.sessionId === null) {
      if (this.collecting) this.early.push(() => this.route(sessionId, handle));
      return;
    }
    if (sessionId === this.sessionId) handle();
  }

  private onPort(sessionId: string, port: MessagePort): void {
    if (this.sessionId === null) {
      if (this.collecting) this.earlyPorts.push({ sessionId, port });
      return;
    }
    if (sessionId !== this.sessionId) return;
    if (this.phase !== 'session') {
      port.close();
      return;
    }
    void this.startRfb(port);
  }

  /** Called once the session id is known: handles what arrived before it. */
  private adoptSession(sessionId: string): void {
    this.sessionId = sessionId;
    this.collecting = false;
    const events = this.early.splice(0);
    const ports = this.earlyPorts.splice(0);
    for (const run of events) run();
    for (const item of ports) this.onPort(item.sessionId, item.port);
  }

  // ---- Form and ended screens ----

  private showForm(error?: string): void {
    this.clearScreen();
    this.phase = 'form';
    this.context.setTitle(this.t('tabTitle'));
    const form = new ConnectForm({
      api: this.api,
      t: this.t,
      initial: this.state.target,
      connect: (target) => void this.connect(target),
    });
    this.form = form;
    if (error !== undefined) form.showError(error);
    this.root.append(form.element);
    this.focusTarget = () => form.firstField.focus();
    void form.load();
  }

  /** Shown when a session ends, or when the session of a restored or moved tab is gone. */
  private showEnded(message: string, detail?: string): void {
    this.teardownRfb();
    this.clearScreen();
    this.phase = 'ended';
    this.sessionId = null;
    this.ready = false;
    if (this.state.sessionId !== undefined) this.update({ sessionId: undefined });
    const target = this.state.target;
    const reconnect = button(
      this.t('reconnect'),
      () => {
        if (target) void this.connect(target);
      },
      'kd-btn-primary',
    );
    reconnect.disabled = target === null;
    this.root.append(
      el(
        'div',
        { class: 'kd-vnc-placeholder', role: 'status' },
        el('p', {}, message),
        ...(detail ? [el('p', { class: 'kd-vnc-muted' }, detail)] : []),
        el(
          'div',
          { class: 'kd-vnc-row' },
          reconnect,
          button(this.t('otherConnection'), () => this.showForm()),
        ),
      ),
    );
    this.focusTarget = () => (reconnect.disabled ? undefined : reconnect.focus());
  }

  // ---- Connecting ----

  private async listProfiles(): Promise<VncProfile[]> {
    try {
      return await this.api.invoke('vnc:profiles:list');
    } catch {
      // Without the list the tab treats the route as unknown and asks again.
      return [];
    }
  }

  /** A direct connection is not encrypted, so the user confirms it every time. */
  private async confirmDirect(label: string): Promise<boolean> {
    const { response } = await this.api.invoke('dialog:message', {
      type: 'warning',
      message: this.t('directWarning'),
      detail: this.t('directWarningDetail', { server: label }),
      buttons: [this.t('directWarningConnect'), this.t('cancel')],
      defaultId: 1,
      cancelId: 1,
    });
    return response === 0;
  }

  private async connect(target: VncTarget): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.connectNow(target);
    } finally {
      this.busy = false;
    }
  }

  private async connectNow(target: VncTarget): Promise<void> {
    const profiles = await this.listProfiles();
    if (this.disposed) return;
    const route = routeOf(target, profiles);
    if (route === null) {
      this.showForm(this.t('profileNotFound'));
      return;
    }
    const label = targetLabel(target, profiles);
    if (route.kind === 'direct') {
      try {
        if (!(await this.confirmDirect(label))) return;
      } catch (error) {
        this.form?.showError(errorText(error));
        return;
      }
      if (this.disposed) return;
    }
    this.update({ target, sessionId: undefined });

    let sshConnectionId: string | undefined;
    if (route.kind === 'ssh') {
      const id = await this.openTunnel(route.sshProfileId, label);
      if (id === null) return;
      sshConnectionId = id;
    }
    this.buildSessionView();
    this.setStatus(this.t('state.connecting'));
    this.collecting = true;
    this.early = [];
    try {
      const result = await this.api.invoke('vnc:connect', {
        target,
        ...(sshConnectionId !== undefined ? { tunnel: { sshConnectionId } } : {}),
      });
      if (this.disposed) {
        this.collecting = false;
        void this.api
          .invoke('vnc:disconnect', { sessionId: result.sessionId })
          .catch(() => undefined);
        return;
      }
      this.title = result.title;
      this.context.setTitle(result.title);
      this.update({ sessionId: result.sessionId });
      this.adoptSession(result.sessionId);
    } catch (error) {
      this.collecting = false;
      this.early = [];
      for (const { port } of this.earlyPorts.splice(0)) port.close();
      if (sshConnectionId !== undefined) this.closeSsh(sshConnectionId);
      if (!this.disposed) this.showForm(errorText(error));
    }
  }

  /** Opens the SSH connection without a shell. Null when it failed or was cancelled. */
  private async openTunnel(sshProfileId: string, label: string): Promise<string | null> {
    this.clearScreen();
    this.phase = 'connecting';
    const status = el('p', { role: 'status', 'aria-live': 'polite' }, this.t('state.connecting'));
    const promptHost = el('div', { class: 'kd-vnc-prompt-host' });
    const abort = new AbortController();
    this.abort = abort;
    const cancel = button(this.t('cancel'), () => {
      abort.abort();
      this.showForm();
    });
    this.root.append(
      el(
        'div',
        { class: 'kd-vnc-connecting' },
        el('h2', { class: 'kd-vnc-heading' }, this.t('connectingTo', { target: label })),
        status,
        promptHost,
        el('div', { class: 'kd-vnc-row' }, cancel),
      ),
    );
    this.focusTarget = () =>
      (promptHost.querySelector<HTMLElement>('input, button') ?? cancel).focus();
    try {
      const { connectionId } = await this.deps.connectSsh({
        api: this.api,
        services: this.context.services,
        target: { profileId: sshProfileId },
        promptHost,
        signal: abort.signal,
        onStatus: (state, message) => {
          status.textContent = message ?? state;
        },
      });
      if (this.disposed || abort.signal.aborted) {
        // The tab went away while connecting. Nothing would ever close this connection.
        this.closeSsh(connectionId);
        return null;
      }
      return connectionId;
    } catch (error) {
      if (!this.disposed && !abort.signal.aborted) this.showForm(errorText(error));
      return null;
    }
  }

  private closeSsh(connectionId: string): void {
    void this.api.invoke('ssh:disconnect', { connectionId }).catch(() => undefined);
  }

  // ---- Restore and move ----

  private async attach(sessionId: string): Promise<void> {
    this.sessionId = sessionId;
    this.buildSessionView();
    this.setStatus(this.t('state.connecting'));
    try {
      const attached = await this.api.invoke('vnc:attach', { sessionId });
      if (this.disposed) return;
      if (!attached || attached.state === 'closed' || attached.state === 'error') {
        this.showEnded(this.t('sessionGone'));
        return;
      }
      this.options = attached.options;
      this.syncToolbar();
      this.applyState(attached.state);
      if (attached.pendingPrompt) {
        this.onPrompt({ sessionId, ...attached.pendingPrompt });
      }
    } catch (error) {
      if (!this.disposed) this.showEnded(this.t('sessionGone'), errorText(error));
    }
  }

  // ---- Session screen ----

  private buildSessionView(): void {
    this.clearScreen();
    this.phase = 'session';
    this.ready = false;
    this.desktopName = undefined;
    const { t } = this;
    const status = el('p', { class: 'kd-vnc-status', role: 'status', 'aria-live': 'polite' });
    const promptHost = el('div', { class: 'kd-vnc-prompt-host' });
    const screen = el('div', {
      class: 'kd-vnc-screen',
      tabindex: '0',
      role: 'application',
      'aria-label': t('screenLabel'),
    });
    screen.addEventListener('click', () => {
      if (this.options.viewOnly) this.focus();
    });

    const control = toggleButton(
      t('controlToggle'),
      !this.options.viewOnly,
      (on) => void this.changeOptions({ viewOnly: !on }),
    );
    const scale = toggleButton(t('scaleToFit'), this.state.scaleToFit, (on) => {
      this.update({ scaleToFit: on });
      if (this.rfb) this.rfb.scaleViewport = on;
    });
    const ctrlAltDel = button(t('sendCtrlAltDel'), () => this.rfb?.sendCtrlAltDel());
    const sendClipboard = toggleButton(
      t('sendClipboard'),
      this.options.clipboardToServer,
      (on) => void this.changeOptions({ clipboardToServer: on }),
    );
    const receiveClipboard = toggleButton(t('receiveClipboard'), this.receiveClipboard, (on) => {
      this.receiveClipboard = on;
    });
    const disconnect = button(t('disconnect'), () => void this.disconnect());
    const all = [control, scale, ctrlAltDel, sendClipboard, receiveClipboard];
    const toolbar = el(
      'div',
      { class: 'kd-vnc-toolbar', role: 'toolbar', 'aria-label': t('toolbarLabel') },
      control,
      scale,
      ctrlAltDel,
      sendClipboard,
      receiveClipboard,
      disconnect,
    );
    this.view = {
      status,
      promptHost,
      screen,
      control,
      scale,
      ctrlAltDel,
      sendClipboard,
      receiveClipboard,
      all,
    };
    for (const node of all) node.disabled = true;
    this.root.append(toolbar, status, promptHost, screen);
    this.focusTarget = () => {
      const prompt = promptHost.querySelector<HTMLElement>('input');
      if (prompt) prompt.focus();
      else if (this.rfb && this.ready) this.rfb.focus();
      else screen.focus();
    };
    this.syncToolbar();
  }

  private setStatus(text: string): void {
    if (this.view) this.view.status.textContent = text;
  }

  /** Enables the buttons once connected and sets each toggle from the current options. */
  private syncToolbar(): void {
    const view = this.view;
    if (!view) return;
    setPressed(view.control, !this.options.viewOnly);
    setPressed(view.scale, this.state.scaleToFit);
    setPressed(view.sendClipboard, this.options.clipboardToServer);
    setPressed(view.receiveClipboard, this.receiveClipboard);
    for (const node of view.all) node.disabled = !this.ready;
    view.ctrlAltDel.disabled = !this.ready || this.options.viewOnly;
    this.syncCursorMode();
  }

  private hideFallbackCursor(): void {
    const canvas = this.view?.screen.querySelector('canvas');
    canvas?.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }));
  }

  private syncCursorMode(): void {
    const view = this.view;
    if (!view) return;
    const viewOnly = this.options.viewOnly;
    view.screen.classList.toggle('kd-vnc-view-only', viewOnly);
    if (this.rfb) this.rfb.showDotCursor = !viewOnly;
    if (viewOnly) this.hideFallbackCursor();
  }

  private applyState(state: EventPayload<'vnc:status'>['state']): void {
    if (state === 'ready') {
      this.ready = true;
      this.setStatus(
        this.desktopName
          ? this.t('connectedTo', { name: this.desktopName })
          : this.t('state.ready'),
      );
    } else if (state === 'authenticating' || state === 'connecting') {
      this.setStatus(this.t(`state.${state}`));
    }
    this.syncToolbar();
  }

  private onStatus(payload: EventPayload<'vnc:status'>): void {
    if (payload.state === 'closed' || payload.state === 'error') {
      const reason = payload.reason ?? 'closed';
      this.showEnded(this.t(`closeReason.${reason}`), payload.message);
      return;
    }
    if (payload.desktopName !== undefined) this.desktopName = payload.desktopName;
    this.applyState(payload.state);
  }

  private onPrompt(payload: EventPayload<'vnc:prompt'>): void {
    const view = this.view;
    const sessionId = this.sessionId;
    if (!view || sessionId === null) return;
    this.hidePrompt?.();
    const prompt: VncPrompt = payload.prompt;
    this.hidePrompt = showPasswordPrompt(view.promptHost, prompt, this.t, (answer) => {
      this.hidePrompt = null;
      this.api
        .invoke('vnc:answer', { sessionId, promptId: payload.promptId, answer })
        .catch((error: unknown) => this.setStatus(errorText(error)));
      this.focus();
    });
  }

  private async disconnect(): Promise<void> {
    await this.close();
    this.showEnded(this.t('closeReason.closed'));
  }

  // ---- Options and clipboard ----

  private async changeOptions(next: Partial<VncSessionOptions>): Promise<void> {
    const sessionId = this.sessionId;
    if (sessionId === null) return;
    const options = { ...this.options, ...next };
    // Turning control off takes effect at once. Turning it on waits for main to enforce it.
    if (options.viewOnly) {
      if (this.rfb) {
        this.rfb.viewOnly = true;
        this.rfb.showDotCursor = false;
      }
      this.view?.screen.classList.add('kd-vnc-view-only');
      this.hideFallbackCursor();
    }
    try {
      await this.api.invoke('vnc:options', { sessionId, options });
    } catch (error) {
      if (this.rfb) this.rfb.viewOnly = this.options.viewOnly;
      this.syncToolbar();
      this.setStatus(errorText(error));
      return;
    }
    if (this.disposed || this.sessionId !== sessionId) return;
    this.options = options;
    if (this.rfb) this.rfb.viewOnly = options.viewOnly;
    this.syncToolbar();
    if (options.clipboardToServer) this.syncClipboard();
  }

  /** Sends the text of this computer's clipboard to the server, while sending is on. */
  private syncClipboard(): void {
    const rfb = this.rfb;
    if (!rfb || !this.ready || !this.options.clipboardToServer || this.options.viewOnly) return;
    const sessionId = this.sessionId;
    if (sessionId === null) return;
    // The app's pages may not read the clipboard, so main does it and returns null when sending is off.
    const read =
      this.deps.readClipboard ??
      (async (id: string) => (await this.api.invoke('vnc:clipboard:read', { sessionId: id })).text);
    read(sessionId).then(
      (text) => {
        if (this.rfb !== rfb || text === null || text === '' || text === this.lastSent) return;
        if (!this.options.clipboardToServer || this.options.viewOnly) return;
        this.lastSent = text;
        rfb.clipboardPasteFrom(text);
      },
      () => {
        // Main could not read the clipboard just now. Try again at the next focus.
      },
    );
  }

  private onServerClipboard(text: string): void {
    if (!this.receiveClipboard) return;
    const sessionId = this.sessionId;
    if (sessionId === null) return;
    const write =
      this.deps.writeClipboard ??
      ((id: string, value: string) =>
        this.api.invoke('vnc:clipboard:write', { sessionId: id, text: value }));
    const run =
      text.length > VNC_CLIPBOARD_MAX
        ? Promise.reject(new Error(this.t('clipboardTooLong')))
        : write(sessionId, text);
    run.catch((error: unknown) =>
      this.setStatus(this.t('clipboardFailed', { message: errorText(error) })),
    );
  }

  // ---- noVNC ----

  private teardownRfb(): void {
    this.portSeq += 1;
    this.hideFallbackCursor();
    const rfb = this.rfb;
    this.rfb = null;
    this.lastSent = '';
    rfb?.disconnect();
  }

  private async startRfb(port: MessagePort): Promise<void> {
    // A newer port replaces the older one: the old noVNC client closes first.
    this.teardownRfb();
    const seq = this.portSeq;
    const view = this.view;
    let Rfb: RfbConstructor;
    try {
      Rfb = await (this.deps.loadRfb ?? defaultLoadRfb)();
    } catch (error) {
      port.close();
      if (seq === this.portSeq && !this.disposed) {
        this.setStatus(this.t('loadFailed', { message: errorText(error) }));
      }
      return;
    }
    if (seq !== this.portSeq || this.disposed || this.view !== view || !view) {
      port.close();
      return;
    }
    const channel = new PortChannel(port);
    // The bridge plays a server that needs no sign-in, so no credentials go to noVNC.
    const rfb = new Rfb(view.screen, channel, { shared: true });
    rfb.viewOnly = this.options.viewOnly;
    rfb.showDotCursor = !this.options.viewOnly;
    rfb.scaleViewport = this.state.scaleToFit;
    rfb.resizeSession = false;
    rfb.addEventListener('clipboard', (event) => {
      const text = (event as CustomEvent<{ text?: unknown }>).detail?.text;
      if (this.rfb === rfb && typeof text === 'string') this.onServerClipboard(text);
    });
    this.rfb = rfb;
    // noVNC has attached its handlers by now, so the channel may report that it is open.
    queueMicrotask(() => channel.open());
    this.syncToolbar();
  }
}

function defaultApi(): BoafodeskApi {
  return (window as unknown as { boafodesk: BoafodeskApi }).boafodesk;
}
