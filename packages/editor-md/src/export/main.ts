import { randomUUID } from 'node:crypto';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ExportFormat, MainRegistry } from '@boafodesk/contracts';
import { app, BrowserWindow, dialog, type FileFilter, type Session } from 'electron';
import { inlineLocalImages } from './images';
import {
  buildPandocArgs,
  createPandocProbe,
  findPandoc,
  pandocFailure,
  pandocSupportsSandbox,
  PANDOC_TIMEOUT_MS,
  runProcess,
} from './pandoc';
import { preparePandocMarkdown } from './pandoc-input';

const FILTERS: Readonly<Record<ExportFormat, FileFilter>> = {
  html: { name: 'HTML', extensions: ['html'] },
  pdf: { name: 'PDF', extensions: ['pdf'] },
  docx: { name: 'Word document', extensions: ['docx'] },
  epub: { name: 'EPUB', extensions: ['epub'] },
};

const probePandoc = createPandocProbe({
  find: () => findPandoc(),
  run: runProcess,
  now: () => Date.now(),
});

/** A file name that is valid on every platform. */
export function defaultFileName(title: string, format: ExportFormat): string {
  const cleaned = [...title]
    .map((char) => (char.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(char) ? '-' : char))
    .join('');
  const base = cleaned.trim() || 'Untitled';
  return `${base.slice(0, 120)}.${format}`;
}

/** Writes next to the target first, so a failed write never leaves half a file. */
async function writeAtomic(path: string, data: string | Uint8Array): Promise<void> {
  const temp = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
  try {
    await writeFile(temp, data);
    await rename(temp, path);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

/** In-memory session shared by PDF exports. Electron keeps every partition until quit. */
const PDF_PARTITION = 'kd-export';
/** The temporary HTML files of PDF exports in progress, the only files their pages may load. */
const pdfFileUrls = new Set<string>();
const guardedSessions = new WeakSet<Session>();

function guardPdfSession(session: Session): void {
  if (guardedSessions.has(session)) return;
  guardedSessions.add(session);
  session.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !(details.url.startsWith('data:') || pdfFileUrls.has(details.url)) });
  });
  session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
}

async function renderPdf(html: string): Promise<Buffer> {
  const folder = await mkdtemp(join(tmpdir(), 'kd-export-'));
  const file = join(folder, 'document.html');
  const fileUrl = pathToFileURL(file).href;
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      javascript: false,
      nodeIntegration: false,
      partition: PDF_PARTITION,
    },
  });
  const session = win.webContents.session;
  pdfFileUrls.add(fileUrl);
  try {
    guardPdfSession(session);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    await writeFile(file, html, 'utf8');
    await win.loadFile(file);
    return await win.webContents.printToPDF({
      pageSize: app.getLocale() === 'en-US' ? 'Letter' : 'A4',
      printBackground: true,
    });
  } finally {
    pdfFileUrls.delete(fileUrl);
    win.destroy();
    await rm(folder, { recursive: true, force: true });
    await Promise.all([session.clearStorageData(), session.clearCache()]);
  }
}

async function runPandoc(
  format: 'docx' | 'epub',
  markdown: string,
  targetPath: string,
  documentFolder: string | null,
  title: string,
  isAllowed: (path: string) => boolean,
): Promise<void> {
  const binary = findPandoc();
  if (!binary) throw new Error('Pandoc is not installed. Get it from https://pandoc.org.');
  const status = await probePandoc();
  if (!pandocSupportsSandbox(status.version)) {
    throw new Error(
      'Your pandoc is too old for a safe export. Update pandoc to version 2.15 or later from https://pandoc.org.',
    );
  }
  const input = await preparePandocMarkdown(markdown, { folder: documentFolder, isAllowed });
  const temp = join(dirname(targetPath), `.${basename(targetPath)}.${randomUUID()}.tmp`);
  const args = buildPandocArgs({ format, outputPath: temp, title });
  try {
    const result = await runProcess(binary, args, input, PANDOC_TIMEOUT_MS);
    if (result.code !== 0) throw pandocFailure(result);
    await rename(temp, targetPath);
  } finally {
    await rm(temp, { force: true });
  }
}

export function registerExportMain(registry: MainRegistry): void {
  registry.handle('export:pandocAvailable', () => probePandoc());

  registry.handle('export:run', async (request, sender) => {
    const { format, documentPath, title } = request;
    const source = format === 'html' || format === 'pdf' ? request.html : request.markdown;
    if (source === undefined) {
      throw new Error(
        `The ${format} export needs ${format === 'html' || format === 'pdf' ? 'html' : 'markdown'}.`,
      );
    }
    const paths = registry.service('paths');
    const documentFolder = documentPath === null ? null : dirname(documentPath);
    const name = defaultFileName(title, format);
    const options = {
      defaultPath: documentFolder === null ? name : join(documentFolder, name),
      filters: [FILTERS[format]],
    };
    const owner = BrowserWindow.fromId(sender.windowId);
    const choice = owner
      ? await dialog.showSaveDialog(owner, options)
      : await dialog.showSaveDialog(options);
    if (choice.canceled || !choice.filePath) return { path: null };
    const target = choice.filePath;

    if (format === 'docx' || format === 'epub') {
      await runPandoc(format, source, target, documentFolder, title, (p) => paths.isAllowed(p));
      return { path: target };
    }
    const inlined = await inlineLocalImages(source, {
      folder: documentFolder,
      isAllowed: (path) => paths.isAllowed(path),
    });
    if (format === 'html') await writeAtomic(target, inlined);
    else await writeAtomic(target, await renderPdf(inlined));
    return { path: target };
  });
}
