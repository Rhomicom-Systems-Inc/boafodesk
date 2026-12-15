import { join } from 'node:path';
import type { MainRegistry } from '@boafodesk/contracts';
import { remoteContentSetting } from '../preview/settings';
import { readBytes } from './bytes';
import { ByteSearches } from './bytes-search';
import { readPdfAsset, readPdfSlice } from './pdf';
import { PreviewHost } from './preview-host';

/**
 * The one preview host of the app. The desktop app reaches it through the
 * exports of `@boafodesk/viewers/main` (record 0030, row 10), since the
 * scheme handler and the frame navigation rule live outside any module.
 */
export const previewHost = new PreviewHost();

/**
 * Where the build copies pdf.js's character maps, standard fonts and
 * WebAssembly decoders (electron.vite.config.ts). This code runs bundled
 * into out/main, so the copy is next to it, inside the app archive when
 * packaged.
 */
const PDF_ASSET_ROOT = join(__dirname, '../pdfjs');

let searches: ByteSearches | null = null;

/** The binary view's searches, once the module has registered. */
export function byteSearches(): ByteSearches | null {
  return searches;
}

export function registerViewerMain(
  registry: MainRegistry,
  host: PreviewHost = previewHost,
  pdfAssetRoot: string = PDF_ASSET_ROOT,
): void {
  // Main checks settings:set against the settings registered here, so the
  // setting the preview tab saves must be registered on this side too.
  registry.registerSetting(remoteContentSetting);
  const access = registry.service('paths');
  host.attach(access, (windowId, channel, payload) => registry.send(windowId, channel, payload));

  registry.handle('viewer:pdf:read', (request) => readPdfSlice(request, access));
  registry.handle('viewer:pdf:asset', (request) => readPdfAsset(pdfAssetRoot, request));
  registry.handle('viewer:preview:open', (request, sender) => host.open(sender.windowId, request));
  registry.handle('viewer:preview:close', (request, sender) => {
    host.close(sender.windowId, request.tabId);
  });

  registry.handle('viewer:bytes:read', (request) => readBytes(request, access));
  const search = new ByteSearches(
    () => access,
    (windowId, event) => registry.send(windowId, 'viewer:bytes:search:event', event),
  );
  searches = search;
  registry.handle('viewer:bytes:search:start', (request, sender) =>
    search.start(sender.windowId, request),
  );
  registry.handle('viewer:bytes:search:cancel', (request, sender) => {
    search.cancel(sender.windowId, request.searchId);
  });
}
