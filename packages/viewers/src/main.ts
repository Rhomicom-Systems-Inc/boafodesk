import type { MainModule } from '@boafodesk/contracts';
import { byteSearches, previewHost, registerViewerMain } from './main/register';

export { PREVIEW_SCHEME_PRIVILEGES } from './main/preview-scheme';

/**
 * Main side of the file viewers (M5.9): the PDF read channels and the
 * `kd-preview:` tokens. From M5.16 also the binary view's read and search
 * channels. The desktop app registers the scheme itself, with
 * the exports below.
 */
export const mainModule: MainModule = {
  id: 'viewers',
  register(registry) {
    registerViewerMain(registry);
  },
};

/** Answers a `kd-preview:` request. Pass it to protocol.handle on the default session. */
export function handlePreviewRequest(request: Request): Promise<Response> {
  return previewHost.handle(request);
}

/** True when a frame of this window may navigate to `url`: only a URL issued to this window. */
export function allowsPreviewNavigation(windowId: number, url: string): boolean {
  return previewHost.allowsFrameNavigation(windowId, url);
}

/**
 * Tells a preview tab that main cancelled its frame's navigation to an
 * external URL, already checked with parseExternalUrl. Rate limited per tab.
 */
export function reportBlockedPreviewNavigation(
  windowId: number,
  frameUrl: string,
  url: string,
): void {
  previewHost.reportBlocked(windowId, frameUrl, url);
}

/**
 * Forgets every preview token of a window and stops its binary searches,
 * when it closes, its page reloads or navigates, or its renderer crashes.
 */
export function forgetViewerWindow(windowId: number): void {
  previewHost.forgetWindow(windowId);
  byteSearches()?.cancelWindow(windowId);
}
