import type {
  Command,
  CommandContext,
  ExportFormat,
  KentedeskApi,
  RendererRegistry,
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

async function exportActive(
  context: CommandContext,
  format: ExportFormat,
  exclusive: ExclusiveRunner | undefined,
): Promise<void> {
  const tab = context.activeTab();
  const instance = tab?.instance;
  if (tab?.kindId !== 'markdown' || !instance?.getText) return;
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
              exclusive,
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
  exclusive: ExclusiveRunner | undefined,
): Command {
  return {
    id,
    titleKey: `${NAMESPACE}:${key}`,
    enabled: (context) => context.activeTab()?.kindId === 'markdown',
    run: (context) => exportActive(context, format, exclusive),
  };
}

export interface ExportRendererOptions {
  /** Runs diagram renders one at a time with the live preview's. Defaults to running directly. */
  exclusive?: ExclusiveRunner;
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
  registry.registerCommand(
    exportCommand('markdown.exportHtml', 'exportHtml', 'html', options.exclusive),
  );
  registry.registerCommand(
    exportCommand('markdown.exportPdf', 'exportPdf', 'pdf', options.exclusive),
  );
  registry.registerCommand(
    exportCommand('markdown.exportDocx', 'exportDocx', 'docx', options.exclusive),
  );
  registry.registerCommand(
    exportCommand('markdown.exportEpub', 'exportEpub', 'epub', options.exclusive),
  );
}
