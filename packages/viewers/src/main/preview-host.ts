import { stat } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import {
  HTML_PREVIEW_MAX_BYTES,
  type EventChannel,
  type EventPayload,
  type InvokeRequest,
  type PathAccess,
  type PreviewOpenResult,
} from '@boafodesk/contracts';
import { canonicalPath } from '@boafodesk/files/main';
import { isHtmlName, servePreview } from './preview-scheme';
import { PreviewTokenStore, type PreviewEntry } from './preview-tokens';

/** Longest URL a blocked-link event carries, as in previewBlockedNavigationSchema. */
export const BLOCKED_URL_MAX = 8192;
/** At most this many blocked-link events per tab in BLOCKED_WINDOW_MS. */
export const BLOCKED_PER_WINDOW = 3;
export const BLOCKED_WINDOW_MS = 1000;

type Send = <C extends EventChannel>(
  windowId: number,
  channel: C,
  payload: EventPayload<C>,
) => void;

/**
 * Main's side of the HTML preview: the token store, the `kd-preview:`
 * request handler and the frame navigation rule. The viewers module attaches
 * the grants and the event sender when it registers. The desktop app calls
 * the rest through the exports of `@boafodesk/viewers/main`.
 */
export class PreviewHost {
  readonly store: PreviewTokenStore;
  private access: PathAccess | null = null;
  private send: Send | null = null;
  /** Recent blocked-link event times, per token. */
  private readonly offered = new Map<string, number[]>();

  constructor(
    store: PreviewTokenStore = new PreviewTokenStore(),
    private readonly now: () => number = Date.now,
  ) {
    this.store = store;
    this.store.onForget((entry) => this.offered.delete(entry.token));
  }

  attach(access: PathAccess, send: Send): void {
    this.access = access;
    this.send = send;
  }

  /** Issues a token for one tab of a window. Throws for a path not granted. */
  async open(
    windowId: number,
    request: InvokeRequest<'viewer:preview:open'>,
  ): Promise<PreviewOpenResult> {
    const access = this.requireAccess();
    // Checked on the text first, so a path no grant names is never touched.
    if (!access.isAllowed(request.path)) throw new Error('Access to this path was not granted');
    if (!isHtmlName(request.path)) return { ok: false, reason: 'not-html' };
    const path = resolve(request.path);
    const file = canonicalPath(path);
    if (!access.isAllowed(file)) throw new Error('Access to this path was not granted');
    if (!isHtmlName(file)) return { ok: false, reason: 'not-html' };

    let size: number;
    try {
      const info = await stat(file);
      if (!info.isFile()) return { ok: false, reason: 'missing' };
      size = info.size;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') return { ok: false, reason: 'missing' };
      throw error;
    }
    if (size > HTML_PREVIEW_MAX_BYTES) return { ok: false, reason: 'too-large' };

    // Open file grants only the file. Its folder is served only when the
    // folder itself is allowed, both where the user found it and where it is.
    const folder = dirname(file);
    const folderAllowed = access.isAllowed(dirname(path)) && access.isAllowed(folder);
    const entry = this.store.issue(windowId, request.tabId, {
      path,
      file,
      name: basename(file),
      folder: folderAllowed ? folder : null,
      allowRemote: request.allowRemote,
    });
    return { ok: true, url: entry.url, scope: entry.folder === null ? 'file' : 'folder' };
  }

  close(windowId: number, tabId: string): void {
    this.store.close(windowId, tabId);
  }

  forgetWindow(windowId: number): void {
    this.store.forgetWindow(windowId);
  }

  handle(request: { readonly url: string; readonly method: string }): Promise<Response> {
    return servePreview(request, this.store, this.access);
  }

  /**
   * True when a frame of this window may go to `url`: the URL issued for a
   * live token of the same window, and nothing else. A fragment is ignored,
   * since it loads the same file.
   */
  allowsFrameNavigation(windowId: number, url: string): boolean {
    const entry = this.store.fromUrl(url);
    return entry !== undefined && entry.windowId === windowId && isIssuedUrl(entry, url);
  }

  /**
   * Main cancelled a frame navigation to an external `url` (already checked
   * with parseExternalUrl). When the frame shows a live token of this window,
   * the token's tab is told, at most a few times a second, so a page cannot
   * flood the window. Nothing is opened here.
   */
  reportBlocked(windowId: number, frameUrl: string, url: string): void {
    if (url.length > BLOCKED_URL_MAX || this.send === null) return;
    const entry = this.store.fromUrl(frameUrl);
    if (entry === undefined || entry.windowId !== windowId) return;
    const now = this.now();
    const recent = (this.offered.get(entry.token) ?? []).filter(
      (time) => now - time < BLOCKED_WINDOW_MS,
    );
    if (recent.length >= BLOCKED_PER_WINDOW) {
      this.offered.set(entry.token, recent);
      return;
    }
    recent.push(now);
    this.offered.set(entry.token, recent);
    this.send(entry.windowId, 'viewer:preview:blocked', { tabId: entry.tabId, url });
  }

  private requireAccess(): PathAccess {
    if (this.access === null) throw new Error('The viewers module is not registered');
    return this.access;
  }
}

/** True when `raw` names exactly the entry's HTML file: same token, same name, no query. */
export function isIssuedUrl(entry: PreviewEntry, raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.host !== entry.token || url.search !== '' || url.username !== '' || url.port !== '') {
    return false;
  }
  let path: string;
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    return false;
  }
  return path === `/${entry.name}`;
}
