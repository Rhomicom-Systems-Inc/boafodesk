import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  session,
  shell,
  webFrameMain,
  type Session,
  type WebContents,
  type WebFrameMain,
} from 'electron';

/**
 * Where the app's own renderer is loaded from. Everything in this file treats
 * any other URL as untrusted.
 *
 * - `dev`: the Vite dev server, loaded from `url` and matched by origin. Only
 *   possible when the app is not packaged.
 * - `file`: the built `index.html` on disk, matched by its exact path.
 */
export type RendererEntry =
  | { readonly kind: 'dev'; readonly url: string; readonly origin: string }
  | { readonly kind: 'file'; readonly path: string };

export interface RendererEntryOptions {
  /** Value of ELECTRON_RENDERER_URL, set by electron-vite in dev. */
  readonly devUrl: string | undefined;
  readonly isPackaged: boolean;
  /** Absolute path of the built renderer `index.html`. */
  readonly indexHtmlPath: string;
}

export function resolveRendererEntry(options: RendererEntryOptions): RendererEntry {
  if (options.devUrl && !options.isPackaged) {
    let parsed: URL;
    try {
      parsed = new URL(options.devUrl);
    } catch {
      throw new Error('ELECTRON_RENDERER_URL is not a valid URL');
    }
    // Other schemes have an opaque origin ("null"), which would match any
    // other opaque origin.
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('ELECTRON_RENDERER_URL must be an http or https URL');
    }
    return { kind: 'dev', url: parsed.href, origin: parsed.origin };
  }
  return { kind: 'file', path: resolve(options.indexHtmlPath) };
}

function samePath(a: string, b: string): boolean {
  // Windows paths are case-insensitive, and the drive letter case can differ
  // between Node and Chromium.
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/** True when `url` points at the app's own renderer. Query and hash are ignored. */
export function isAppUrl(entry: RendererEntry, url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (entry.kind === 'dev') {
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      parsed.origin === entry.origin
    );
  }
  if (parsed.protocol !== 'file:' || parsed.host !== '') return false;
  let path: string;
  try {
    path = fileURLToPath(parsed);
  } catch {
    return false;
  }
  return samePath(resolve(path), entry.path);
}

/**
 * Builds the guard the IPC router uses: the sender must be the top frame of
 * its window and must be showing the app's own renderer.
 */
export function createFrameGuard(entry: RendererEntry): (frame: WebFrameMain | null) => boolean {
  return (frame) => {
    if (!frame || frame.isDestroyed() || frame.parent !== null) return false;
    return isAppUrl(entry, frame.url);
  };
}

const EXTERNAL_PROTOCOLS: ReadonlySet<string> = new Set(['http:', 'https:', 'mailto:']);

/**
 * Returns the normalized URL if it may be handed to the operating system, or
 * null. Only http, https and mailto are allowed. Web URLs need a host and must
 * not carry a user name or password, which is a common way to disguise the
 * real host.
 */
export function parseExternalUrl(raw: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (!EXTERNAL_PROTOCOLS.has(parsed.protocol)) return null;
  if (parsed.protocol !== 'mailto:') {
    if (parsed.hostname === '' || parsed.username !== '' || parsed.password !== '') return null;
  }
  return parsed.href;
}

/**
 * The only way the app opens something outside itself. Resolves to false when
 * the URL is not allowed or the operating system could not open it.
 */
export async function openExternalSafe(raw: string): Promise<boolean> {
  const url = parseExternalUrl(raw);
  if (url === null) return false;
  try {
    await shell.openExternal(url);
    return true;
  } catch (error) {
    console.error('Could not open external URL:', error);
    return false;
  }
}

/**
 * The renderer's Content Security Policy. Nothing remote is allowed. Frames
 * may show only the HTML preview's `kd-preview:` pages, which carry their own
 * stricter policy, and main decides every frame navigation (see
 * hardenWebContents). The same text is in the `<meta>` tag of the renderer's
 * index.html, which is what applies to the packaged app (file:// responses
 * have no headers). A unit test keeps the two in step.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: kd-file: https:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  'frame-src kd-preview:',
].join('; ');

/** Replaces any Content-Security-Policy response header with the app's policy. */
export function withCspHeader(
  headers: Record<string, string[]> | undefined,
): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    if (name.toLowerCase() !== 'content-security-policy') result[name] = value;
  }
  result['Content-Security-Policy'] = [CONTENT_SECURITY_POLICY];
  return result;
}

/** Denies every permission and, in dev, sets the CSP header on dev server responses. */
export function hardenSession(ses: Session, entry: RendererEntry): void {
  ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);

  if (entry.kind === 'dev') {
    ses.webRequest.onHeadersReceived({ urls: [`${entry.origin}/*`] }, (details, callback) => {
      callback({ responseHeaders: withCspHeader(details.responseHeaders) });
    });
  }
}

/**
 * The one exception to "frames never navigate": the HTML preview (M5.9).
 * Implemented by `@boafodesk/viewers/main`.
 */
export interface FrameNavigationRule {
  /** True when a frame of this window may load `url`: a preview URL issued to this window. */
  allows(windowId: number, url: string): boolean;
  /**
   * Main cancelled a frame's navigation to `url`, an http, https or mailto
   * URL that passed parseExternalUrl. `frameUrl` is what the frame shows now.
   * The rule may offer the link to the tab. It must never open it.
   */
  blocked(windowId: number, frameUrl: string, url: string): void;
}

/** Chromium's net error for a request the page's own policy refused. */
const ERR_BLOCKED_BY_CSP = -30;
/** Preview frames remembered per window. Far more than a window shows at once. */
const PREVIEW_FRAMES_MAX = 512;

function windowIdOf(contents: WebContents): number | undefined {
  return BrowserWindow.fromWebContents(contents)?.id;
}

/**
 * True for a frame directly below the top frame of a page showing the app's
 * renderer, the only place a preview frame can be.
 */
function isAppChildFrame(entry: RendererEntry, frame: WebFrameMain | null | undefined): boolean {
  if (!frame || frame.isDestroyed()) return false;
  const parent = frame.parent;
  return parent !== null && parent.parent === null && isAppUrl(entry, parent.url);
}

/** Locks one web contents to the app's own renderer. */
export function hardenWebContents(
  contents: WebContents,
  entry: RendererEntry,
  frames?: FrameNavigationRule,
): void {
  contents.setWindowOpenHandler(({ url }) => {
    void openExternalSafe(url);
    return { action: 'deny' };
  });

  contents.on('will-navigate', (event) => {
    if (!isAppUrl(entry, event.url)) event.preventDefault();
  });
  contents.on('will-redirect', (event) => {
    if (!isAppUrl(entry, event.url)) event.preventDefault();
  });
  // The preview URL each frame was last allowed to load, by frame tree node
  // id. A frame whose link the window policy blocked shows an error page by
  // the time main hears of it, so its own URL no longer names the preview.
  const previewOf = new Map<number, string>();
  // Offers a cancelled web or mail link of a preview frame to its tab. Only
  // frames directly below the app's top frame can show a preview.
  const offerBlocked = (frame: WebFrameMain | null | undefined, url: string): void => {
    if (!frames || !frame || !isAppChildFrame(entry, frame)) return;
    const windowId = windowIdOf(contents);
    const external = parseExternalUrl(url);
    if (windowId === undefined || external === null) return;
    frames.blocked(windowId, previewOf.get(frame.frameTreeNodeId) ?? frame.url, external);
  };
  // Also covers frames below the top frame. They may only load a preview URL
  // main issued to this window. Every other frame navigation is cancelled.
  contents.on('will-frame-navigate', (event) => {
    if (event.isMainFrame) {
      if (!isAppUrl(entry, event.url)) event.preventDefault();
      return;
    }
    const windowId = frames ? windowIdOf(contents) : undefined;
    const frame = event.frame;
    if (
      frames &&
      windowId !== undefined &&
      frame &&
      isAppChildFrame(entry, frame) &&
      frames.allows(windowId, event.url)
    ) {
      previewOf.delete(frame.frameTreeNodeId);
      previewOf.set(frame.frameTreeNodeId, event.url);
      if (previewOf.size > PREVIEW_FRAMES_MAX) {
        const [oldest] = previewOf.keys();
        if (oldest !== undefined) previewOf.delete(oldest);
      }
      return;
    }
    event.preventDefault();
    offerBlocked(frame, event.url);
  });
  // The window's `frame-src kd-preview:` stops a frame's web and mail links
  // before will-frame-navigate sees them. Such a navigation fails with
  // ERR_BLOCKED_BY_CSP, which is where the tab learns of it.
  contents.on(
    'did-fail-provisional-load',
    (_event, errorCode, _description, url, isMainFrame, processId, routingId) => {
      if (isMainFrame || errorCode !== ERR_BLOCKED_BY_CSP) return;
      offerBlocked(webFrameMain.fromId(processId, routingId), url);
    },
  );
  contents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
}

/**
 * Applies the shell's security rules to every session and web contents the
 * app creates, now and later. Call once, before the app is ready.
 */
export function installSecurity(entry: RendererEntry, frames?: FrameNavigationRule): void {
  const hardened = new WeakSet<Session>();
  const hardenOnce = (ses: Session): void => {
    if (hardened.has(ses)) return;
    hardened.add(ses);
    hardenSession(ses, entry);
  };

  app.on('web-contents-created', (_event, contents) => hardenWebContents(contents, entry, frames));
  app.on('session-created', hardenOnce);
  void app.whenReady().then(() => hardenOnce(session.defaultSession));
}
