import {
  HTML_PREVIEW_EXTENSIONS,
  HTML_PREVIEW_KIND_ID,
  HTML_PREVIEW_MAX_BYTES,
  type RendererRegistry,
  type TabKind,
} from '@boafodesk/contracts';
import { mountHtmlPreview } from './preview-tab';
import { remoteContentSetting } from './settings';
import {
  createHtmlPreviewState,
  htmlPreviewStateSchema,
  restoreHtmlPreviewState,
  type HtmlPreviewState,
} from './state';
import { previewTranslations } from './translations';

export const htmlPreviewKind: TabKind<HtmlPreviewState> = {
  id: HTML_PREVIEW_KIND_ID,
  titleKey: 'viewers:preview.title',
  stateSchema: htmlPreviewStateSchema,
  create: createHtmlPreviewState,
  restore: restoreHtmlPreviewState,
  render: mountHtmlPreview,
};

/** The HTML preview tab kind and its file handler. */
export function registerHtmlPreview(registry: RendererRegistry): void {
  registry.registerTranslations('viewers', 'en', previewTranslations);
  registry.registerSetting(remoteContentSetting);
  registry.registerTabKind(htmlPreviewKind);
  registry.registerFileHandler({
    kindId: HTML_PREVIEW_KIND_ID,
    // Below the code editor's 0, so HTML opens in the editor and the preview is a choice.
    priority: -10,
    extensions: HTML_PREVIEW_EXTENSIONS,
    maxBytes: HTML_PREVIEW_MAX_BYTES,
    createInit: (path) => ({ path }),
    pathOf: (state) => {
      const parsed = htmlPreviewStateSchema.safeParse(state);
      return parsed.success ? parsed.data.path : null;
    },
  });
}
