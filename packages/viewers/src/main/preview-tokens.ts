import { randomBytes } from 'node:crypto';
import {
  PREVIEW_SCHEME,
  PREVIEW_TOKENS_PER_WINDOW_MAX,
  previewTokenSchema,
  type PreviewToken,
} from '@boafodesk/contracts';

/** What one live token serves, fixed when it is issued. */
export interface PreviewEntry {
  readonly token: PreviewToken;
  readonly windowId: number;
  readonly tabId: string;
  /** The path the renderer asked for, resolved but not followed. */
  readonly path: string;
  /** Where the HTML file really is (canonical). */
  readonly file: string;
  /** The file name in the issued URL: the last part of `file`. */
  readonly name: string;
  /** The canonical folder whose files the token also serves, or null for a file opened alone. */
  readonly folder: string | null;
  readonly allowRemote: boolean;
  /** The exact URL the tab's frame may load. */
  readonly url: string;
}

export type PreviewEntryInit = Omit<PreviewEntry, 'token' | 'windowId' | 'tabId' | 'url'>;

/** Thrown when a window already holds PREVIEW_TOKENS_PER_WINDOW_MAX tokens. */
export class TooManyPreviewsError extends Error {
  constructor() {
    super('Too many previews are open in this window');
    this.name = 'TooManyPreviewsError';
  }
}

/** The URL of the HTML file a token serves. The name is one path segment, so relative links resolve. */
export function previewUrl(token: PreviewToken, name: string): string {
  return `${PREVIEW_SCHEME}://${token}/${encodeURIComponent(name)}`;
}

/** The token in the host part of a `kd-preview:` URL, or null for any other URL. */
export function tokenOfUrl(raw: string): PreviewToken | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== `${PREVIEW_SCHEME}:`) return null;
  const parsed = previewTokenSchema.safeParse(url.host);
  return parsed.success ? parsed.data : null;
}

/**
 * Live preview tokens, one per (window, tab). Tab ids come from the renderer
 * and survive a move between windows, so a tab id alone never finds a token.
 */
export class PreviewTokenStore {
  private readonly byToken = new Map<PreviewToken, PreviewEntry>();
  private readonly byWindow = new Map<number, Map<string, PreviewToken>>();
  private readonly forgetListeners = new Set<(entry: PreviewEntry) => void>();

  constructor(
    private readonly perWindowMax: number = PREVIEW_TOKENS_PER_WINDOW_MAX,
    private readonly random: (size: number) => Buffer = randomBytes,
  ) {}

  /** Issues a fresh token for the tab and forgets the tab's earlier one. */
  issue(windowId: number, tabId: string, init: PreviewEntryInit): PreviewEntry {
    const tabs = this.byWindow.get(windowId);
    const earlier = tabs?.get(tabId);
    const others = (tabs?.size ?? 0) - (earlier === undefined ? 0 : 1);
    if (others >= this.perWindowMax) throw new TooManyPreviewsError();
    if (earlier !== undefined) this.forgetToken(earlier);

    let token: PreviewToken;
    do {
      token = this.random(32).toString('hex');
    } while (this.byToken.has(token));
    const entry: PreviewEntry = {
      ...init,
      token,
      windowId,
      tabId,
      url: previewUrl(token, init.name),
    };
    this.byToken.set(token, entry);
    const windowTabs = this.byWindow.get(windowId) ?? new Map<string, PreviewToken>();
    windowTabs.set(tabId, token);
    this.byWindow.set(windowId, windowTabs);
    return entry;
  }

  get(token: string): PreviewEntry | undefined {
    return this.byToken.get(token);
  }

  /** The live entry whose URL host is this URL's token, or undefined. */
  fromUrl(url: string): PreviewEntry | undefined {
    const token = tokenOfUrl(url);
    return token === null ? undefined : this.byToken.get(token);
  }

  close(windowId: number, tabId: string): void {
    const token = this.byWindow.get(windowId)?.get(tabId);
    if (token !== undefined) this.forgetToken(token);
  }

  forgetWindow(windowId: number): void {
    const tabs = this.byWindow.get(windowId);
    if (!tabs) return;
    for (const token of [...tabs.values()]) this.forgetToken(token);
  }

  countFor(windowId: number): number {
    return this.byWindow.get(windowId)?.size ?? 0;
  }

  onForget(listener: (entry: PreviewEntry) => void): void {
    this.forgetListeners.add(listener);
  }

  private forgetToken(token: PreviewToken): void {
    const entry = this.byToken.get(token);
    if (!entry) return;
    this.byToken.delete(token);
    const tabs = this.byWindow.get(entry.windowId);
    tabs?.delete(entry.tabId);
    if (tabs?.size === 0) this.byWindow.delete(entry.windowId);
    for (const listener of this.forgetListeners) listener(entry);
  }
}
