import { basename, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';
import { MessageChannelMain, net, session, WebContentsView, type Session } from 'electron';
import type { RunnerRequest } from '../runner/protocol';
import { isRunnerUrlAllowed } from './runner-allow-list';
import type { SpeedTestRunner, RunnerTestSpec } from './runner-api';
import {
  createRunnerController,
  type RunnerPageEvents,
  type RunnerPageHandle,
} from './runner-controller';
import { RUNNER_CONTENT_SECURITY_POLICY, withRunnerCspHeader } from './runner-csp';
import { RUNNER_SCHEME, runnerAssetPath, runnerPageUrl } from './runner-scheme';

export { RUNNER_SCHEME_PRIVILEGES } from './runner-scheme';

export interface RunnerWindowOptions {
  /** Absolute path of the built speed-runner.html, or the dev server URL of it. */
  readonly page:
    | { readonly kind: 'file'; readonly path: string }
    | { readonly kind: 'url'; readonly url: string };
  /** Absolute path of the built speed-runner preload. */
  readonly preloadPath: string;
}

/** In memory only: no "persist:" prefix, so nothing reaches the disk. */
export const RUNNER_PARTITION = 'speed-runner';
/** The one IPC message the page gets: its port. The preload listens for it. */
export const RUNNER_PORT_CHANNEL = 'speed-runner:port';

/** Serves the built page's directory on kd-speed://runner/, in this session only. */
function serveBuiltPage(ses: Session, rootDir: string): void {
  if (ses.protocol.isProtocolHandled(RUNNER_SCHEME)) return;
  ses.protocol.handle(RUNNER_SCHEME, async (request) => {
    const path = request.method === 'GET' ? runnerAssetPath(rootDir, request.url) : null;
    if (path === null) return new Response(null, { status: 404 });
    const file = await net.fetch(pathToFileURL(path).href);
    const headers = new Headers(file.headers);
    headers.set('Content-Security-Policy', RUNNER_CONTENT_SECURITY_POLICY);
    return new Response(file.body, { status: file.status, headers });
  });
}

function prepareSession(
  options: RunnerWindowOptions,
  pageUrl: string,
  spec: RunnerTestSpec,
): Session {
  const ses = session.fromPartition(RUNNER_PARTITION);
  // One listener per session: each test replaces the last test's rule.
  ses.webRequest.onBeforeRequest((details, callback) => {
    const allowed = isRunnerUrlAllowed(
      { page: pageUrl, provider: spec.provider, libreSpeedUrl: spec.libreSpeedUrl },
      details.url,
    );
    callback({ cancel: !allowed });
  });
  if (options.page.kind === 'file') {
    serveBuiltPage(ses, dirname(options.page.path));
  } else {
    // In dev the app's security setup sends the app page's policy for every
    // dev server response, which blocks the providers. This page gets its own,
    // which is stricter apart from connect-src.
    const origin = new URL(options.page.url).origin;
    ses.webRequest.onHeadersReceived({ urls: [`${origin}/*`] }, (details, callback) => {
      callback({ responseHeaders: withRunnerCspHeader(details.responseHeaders) });
    });
  }
  return ses;
}

async function openElectronPage(
  options: RunnerWindowOptions,
  spec: RunnerTestSpec,
  events: RunnerPageEvents,
): Promise<RunnerPageHandle> {
  const pageUrl =
    options.page.kind === 'file' ? runnerPageUrl(basename(options.page.path)) : options.page.url;
  const ses = prepareSession(options, pageUrl, spec);
  // A view that is never attached to a window: it renders and runs scripts,
  // but is not a BrowserWindow, so it never counts toward the app's windows.
  const view = new WebContentsView({
    webPreferences: {
      session: ses,
      preload: options.preloadPath,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      backgroundThrottling: false,
      spellcheck: false,
    },
  });
  const contents = view.webContents;
  // The handle keeps the view referenced: a view nothing holds can be
  // garbage collected, which closes its page in the middle of a test.
  let held: WebContentsView | null = view;
  let destroyed = false;
  let port: Electron.MessagePortMain | null = null;

  const destroy = (): void => {
    if (destroyed) return;
    destroyed = true;
    port?.close();
    if (held && !held.webContents.isDestroyed()) held.webContents.close();
    held = null;
  };

  contents.on('render-process-gone', () => {
    if (!destroyed) events.gone();
  });
  contents.on('destroyed', () => {
    if (!destroyed) events.gone();
  });

  try {
    await contents.loadURL(pageUrl);
  } catch (error) {
    destroy();
    throw error;
  }
  if (destroyed || contents.isDestroyed()) throw new Error('The test page closed while loading');

  const channel = new MessageChannelMain();
  port = channel.port1;
  port.on('message', (event) => events.message(event.data));
  port.on('close', () => {
    if (!destroyed) events.gone();
  });
  port.start();
  contents.postMessage(RUNNER_PORT_CHANNEL, null, [channel.port2]);

  return {
    post(message: RunnerRequest) {
      if (!destroyed) port?.postMessage(message);
    },
    destroy,
  };
}

/**
 * Runs tests in a hidden page owned by main. The page exists only while a test
 * runs, has its own in-memory session with a request allow-list, and talks to
 * main only over a MessagePort. The built page needs RUNNER_SCHEME_PRIVILEGES
 * registered before the app is ready.
 */
export function createRunnerWindow(options: RunnerWindowOptions): SpeedTestRunner {
  return createRunnerController({
    openPage: (spec, events) => openElectronPage(options, spec, events),
  });
}
