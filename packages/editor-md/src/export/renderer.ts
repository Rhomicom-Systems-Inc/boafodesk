import type {
  Command,
  CommandContext,
  ExportFormat,
  KentedeskApi,
  RendererRegistry,
  TabInstance,
} from '@kentedesk/contracts';
import { markdownToHtml, sanitizeThemeCss, type ExclusiveRunner } from './html';

const NAMESPACE = 'editor-md-export';
const PANDOC_URL = 'https://pandoc.org';

function api(): KentedeskApi {
  return (window as unknown as { kentedesk: KentedeskApi }).kentedesk;
}

/** File name without its extension, or null when there is no path. */
export function titleFromPath(path: string | null): string {
  if (!path) return 'Untitled';
  const name = path.split(/[\\/]/).pop() ?? '';
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  return base === '' ? 'Untitled' : base;
}

/** CSS of the user's chosen theme, or undefined when the theme is built in or cannot be read. */
async function userThemeCss(context: CommandContext): Promise<string | undefined> {
  try {
    const id = context.settings.get<string>('markdown.theme');
    if (typeof id !== 'string' || id === '') return undefined;
    const themes = await api().invoke('theme:list');
    if (!themes.some((theme) => theme.id === id)) return undefined;
    const { css } = await api().invoke('theme:read', { id });
    return sanitizeThemeCss(css);
  } catch {
    return undefined;
  }
}

/** The active tab's instance when it is a Markdown document that can be exported. */
function exportable(
  context: CommandContext,
  ready: ExportRendererOptions['ready'],
): TabInstance | undefined {
  const tab = context.activeTab();
  const instance = tab?.instance;
  if (tab?.kindId !== 'markdown' || !instance?.getText) return undefined;
  return ready && !ready(instance) ? undefined : instance;
}

async function exportActive(
  context: CommandContext,
  format: ExportFormat,
  options: ExportRendererOptions,
): Promise<void> {
  const instance = exportable(context, options.ready);
  if (!instance?.getText) return;
  const markdown = instance.getText();
  const documentPath = instance.getPath?.() ?? null;
  const title = titleFromPath(documentPath);
  try {
    if (format === 'docx' || format === 'epub') {
      const pandoc = await api().invoke('export:pandocAvailable');
      if (!pandoc.available) {
        context.showStatus(context.translate(`${NAMESPACE}:pandocMissing`, { url: PANDOC_URL }));
        return;
      }
    }
    context.showStatus(context.translate(`${NAMESPACE}:exporting`));
    const request =
      format === 'docx' || format === 'epub'
        ? { markdown }
        : {
            html: await markdownToHtml(markdown, {
              title,
              themeCss: await userThemeCss(context),
              exclusive: options.exclusive,
            }),
          };
    const { path } = await api().invoke('export:run', { format, documentPath, title, ...request });
    context.showStatus(path === null ? null : context.translate(`${NAMESPACE}:exported`, { path }));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    context.showStatus(context.translate(`${NAMESPACE}:failed`, { message }));
  }
}

function exportCommand(
  id: string,
  key: string,
  format: ExportFormat,
  options: ExportRendererOptions,
): Command {
  return {
    id,
    titleKey: `${NAMESPACE}:${key}`,
    enabled: (context) => exportable(context, options.ready) !== undefined,
    run: (context) => exportActive(context, format, options),
  };
}

export interface ExportRendererOptions {
  /** Runs diagram renders one at a time with the live preview's. Defaults to running directly. */
  exclusive?: ExclusiveRunner;
  /** False while the tab's text is not loaded, so an empty document is not exported. */
  ready?: (instance: TabInstance) => boolean;
}

export function registerExportRenderer(
  registry: RendererRegistry,
  options: ExportRendererOptions = {},
): void {
  registry.registerTranslations(NAMESPACE, 'en', {
    exportHtml: 'Export as HTML',
    exportPdf: 'Export as PDF',
    exportDocx: 'Export as Word document (DOCX)',
    exportEpub: 'Export as EPUB',
    exporting: 'Exporting...',
    exported: 'Exported to {{path}}',
    failed: 'Export failed: {{message}}',
    pandocMissing:
      'Word and EPUB export need pandoc, which is not installed. Get it from {{url}} and try again.',
  });
  registry.registerCommand(exportCommand('markdown.exportHtml', 'exportHtml', 'html', options));
  registry.registerCommand(exportCommand('markdown.exportPdf', 'exportPdf', 'pdf', options));
  registry.registerCommand(exportCommand('markdown.exportDocx', 'exportDocx', 'docx', options));
  registry.registerCommand(exportCommand('markdown.exportEpub', 'exportEpub', 'epub', options));
}
