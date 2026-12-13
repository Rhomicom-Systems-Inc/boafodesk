import type { BoafodeskApi } from '@boafodesk/contracts';

type AssetKind = 'cmap' | 'font' | 'wasm';

/** pdf.js names the three kinds of data file by the option that locates them. */
const KIND_BY_OPTION: Readonly<Record<string, AssetKind>> = {
  cMapUrl: 'cmap',
  standardFontDataUrl: 'font',
  wasmUrl: 'wasm',
};

/**
 * Where pdf.js would fetch its data files from. Nothing is ever fetched from
 * it: the factory below answers every request over IPC. The value only has to
 * be set, because pdf.js skips a data file whose option is empty.
 */
export const PDF_ASSET_BASE = 'kd-pdf-assets:/';

/**
 * Hands pdf.js its character maps, standard fonts and WebAssembly decoders
 * from the files shipped with the app. The window loads from `file:`, where
 * pdf.js cannot fetch them by URL, so main serves them over `viewer:pdf:asset`.
 * pdf.js asks the page for them (not the worker) when `useWorkerFetch` is off.
 */
export function createAssetFactory(
  api: () => BoafodeskApi,
): new (options: Record<string, unknown>) => { fetch(request: object): Promise<Uint8Array> } {
  return class AppBinaryDataFactory {
    // pdf.js passes the URL options to the constructor. They are not used.
    constructor(options: Record<string, unknown>) {
      void options;
    }

    async fetch({ kind, filename }: { kind?: string; filename?: string }): Promise<Uint8Array> {
      const assetKind = kind === undefined ? undefined : KIND_BY_OPTION[kind];
      if (assetKind === undefined || filename === undefined) {
        throw new Error(`pdf.js asked for an unknown data file: ${String(kind)}`);
      }
      const result = await api().invoke('viewer:pdf:asset', { kind: assetKind, name: filename });
      if (result === null) throw new Error(`The app has no ${assetKind} file named ${filename}.`);
      return result.data;
    }
  };
}
